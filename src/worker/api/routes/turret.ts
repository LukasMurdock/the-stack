import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import { makeTurretDb } from "../../../bindings/d1/turret/db";
import { turretSessions } from "../../../bindings/d1/turret/schema";
import { turretInitResponseSchema } from "../../../contracts/turret";
import { getRequestLocation } from "../../../lib/cloudflareRequest";
import { DAY_MS } from "../../../lib/time";
import { createAuth } from "../../auth";
import { readTurretFeatures } from "../../turret/features";
import { resolveTurretModeStatus } from "../../turret/mode";
import {
	ErrorResponseSchema,
	disabledIngestResponse,
	getComplianceBundle,
	recordUserWeeklyActivity,
	requireTurretOrigin,
} from "./_shared/turret-ingest";
import type { TurretEnv } from "./_shared/turret-ingest";
import { signUploadToken } from "./_shared/turret-upload-token";
import { turretSessionEventRoutes } from "./turret-session-events";

const turretApp = new OpenAPIHono<TurretEnv>();

const InitBodySchema = z
	.object({
		journey_id: z.string().optional(),
		initial_url: z.string().optional(),
	})
	.openapi("TurretInitBody");

function readOptionalInitBody(
	contentType: string,
	readValidJson: () => z.infer<typeof InitBodySchema>
): z.infer<typeof InitBodySchema> | undefined {
	if (!contentType.includes("application/json")) {
		return undefined;
	}
	try {
		return readValidJson();
	} catch {
		return undefined;
	}
}

function buildSessionInsertRow(input: {
	sessionId: string;
	now: number;
	retentionExpiresAt: number;
	policyVersion: string;
	init: z.infer<typeof InitBodySchema> | undefined;
	request: Request;
	user: { id: string; email?: string | null };
	storeUserEmail: boolean;
	version: WorkerVersionMetadata | undefined;
}) {
	const {
		sessionId,
		now,
		retentionExpiresAt,
		policyVersion,
		init,
		request,
		user,
		storeUserEmail,
		version,
	} = input;
	const initialUrl = init?.initial_url ?? request.headers.get("Referer");
	const location = getRequestLocation(request);
	return {
		location,
		row: {
			sessionId,
			startedAt: new Date(now),
			createdAt: new Date(now),
			updatedAt: new Date(now),
			rrwebStartTsMs: null,
			rrwebLastTsMs: null,
			initialUrl,
			lastUrl: initialUrl,
			journeyId: init?.journey_id ?? null,
			userId: user.id,
			userEmail: storeUserEmail ? (user.email ?? null) : null,
			workerVersionId: version?.id || null,
			workerVersionTag: version?.tag || null,
			workerVersionTimestamp: version?.timestamp || null,
			userAgent: request.headers.get("User-Agent"),
			country: location.country ?? null,
			colo: location.colo ?? null,
			hasError: false,
			captureBlocked: false,
			captureBlockedReason: null,
			errorCount: 0,
			chunkCount: 0,
			policyVersion,
			retentionExpiresAt: new Date(retentionExpiresAt),
			endedAt: null,
		},
	};
}

turretApp.post("/turret/session/init", requireTurretOrigin, (c) =>
	c.redirect("/api/turret/replay-session/init", 307)
);
turretApp.post("/turret/session/:id/blocked", requireTurretOrigin, (c) =>
	c.redirect(`/api/turret/replay-session/${c.req.param("id")}/blocked`, 307)
);
turretApp.post("/turret/session/:id/error", requireTurretOrigin, (c) =>
	c.redirect(`/api/turret/replay-session/${c.req.param("id")}/error`, 307)
);
turretApp.post("/turret/session/:id/chunk", requireTurretOrigin, (c) =>
	c.redirect(`/api/turret/replay-session/${c.req.param("id")}/chunk`, 307)
);
turretApp.post("/turret/session/:id/feedback", requireTurretOrigin, (c) =>
	c.redirect(`/api/turret/replay-session/${c.req.param("id")}/feedback`, 307)
);

export { turretApp };

export const routes = turretApp
	.openapi(
		createRoute({
			method: "post",
			path: "/turret/replay-session/init",
			middleware: [requireTurretOrigin] as const,
			request: {
				body: {
					content: {
						"application/json": {
							schema: InitBodySchema,
						},
					},
					required: false,
				},
			},
			responses: {
				200: {
					description: "Initialize a Turret replay session",
					content: {
						"application/json": {
							schema: z
								.object(turretInitResponseSchema.shape)
								.openapi("TurretInitResponse"),
						},
					},
				},
				401: {
					description: "Unauthorized",
					content: {
						"application/json": {
							schema: ErrorResponseSchema,
						},
					},
				},
				500: {
					description: "Server misconfigured",
					content: {
						"application/json": {
							schema: ErrorResponseSchema,
						},
					},
				},
				503: {
					description: "Turret ingestion unavailable",
					content: {
						"application/json": {
							schema: ErrorResponseSchema,
						},
					},
				},
			},
		}),
		async (c) => {
			const now = Date.now();
			const env = c.env;
			const policy = await getComplianceBundle(env);
			const mode = resolveTurretModeStatus({
				modeRaw: env.TURRET_MODE,
				hasSigningKey: Boolean(env.TURRET_SIGNING_KEY),
			});
			const signingKey = env.TURRET_SIGNING_KEY;
			if (!mode.ingestEnabled || !signingKey) {
				return c.json(disabledIngestResponse(mode), 503, {
					"Cache-Control": "no-store",
				});
			}

			const init = readOptionalInitBody(
				c.req.header("Content-Type") ?? "",
				() => c.req.valid("json")
			);

			const auth = createAuth(env, c.executionCtx);
			const session = await auth.api.getSession({
				headers: c.req.raw.headers,
			});
			if (!session?.user) {
				return c.json({ error: "Unauthorized" }, 401);
			}

			const sessionId = crypto.randomUUID();
			const exp = now + 15 * 60 * 1000;
			const uploadToken = await signUploadToken(signingKey, {
				sid: sessionId,
				exp,
				pv: policy.version,
			});

			const retentionExpiresAt = now + policy.retentionDays * DAY_MS;
			const { storeUserEmail } = await readTurretFeatures(env);
			const { location, row } = buildSessionInsertRow({
				sessionId,
				now,
				retentionExpiresAt,
				policyVersion: policy.version,
				init,
				request: c.req.raw,
				user: session.user,
				storeUserEmail,
				version: env.CF_VERSION_METADATA,
			});

			await makeTurretDb(env.TURRET_DB)
				.insert(turretSessions)
				.values(row);

			await recordUserWeeklyActivity(env, session.user.id, now);

			env.TURRET_ANALYTICS?.writeDataPoint({
				blobs: ["session_init", policy.version, location.colo ?? ""],
				doubles: [1],
			});

			return c.json(
				{
					session_id: sessionId,
					upload_token: uploadToken,
					upload_expires_at: exp,
					policy_version: policy.version,
					rrweb: policy.rrweb,
					console: policy.console,
				},
				200,
				{
					"Cache-Control": "no-store",
				}
			);
		}
	)
	.route("/", turretSessionEventRoutes);
