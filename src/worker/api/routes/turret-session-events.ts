import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import { eq } from "drizzle-orm";
import { makeTurretDb } from "../../../bindings/d1/turret/db";
import {
	turretSessions,
	turretUserFeedback,
} from "../../../bindings/d1/turret/schema";
import {
	turretFeedbackBodySchema,
	turretReplayChunkSchema,
} from "../../../contracts/turret";
import { jsonBytes } from "../../../contracts/turret-ingest";
import { turretOutcomeBodySchema } from "../../../contracts/turret-outcomes";
import { turretTimestampMsSchema } from "../../../contracts/turret-time-range";
import { getRequestLocation } from "../../../lib/cloudflareRequest";
import { commitReplayChunk } from "../../turret/chunks";
import { persistError } from "../../turret/errors";
import { fingerprintException } from "../../turret/fingerprinting";
import { recordOutcomeEvent } from "../../turret/outcomes";
import {
	ErrorResponseSchema,
	OkResponseSchema,
	limitReplayChunk,
	requireTurretOrigin,
	requireUpload,
} from "./_shared/turret-ingest";
import type { TurretEnv } from "./_shared/turret-ingest";

const sessionEventApp = new OpenAPIHono<TurretEnv>();

const sessionParams = z.object({
	id: z.string().openapi({ example: "<session-id>" }),
});
const authHeaders = z.object({
	authorization: z.string().openapi({ example: "Bearer <token>" }),
});

const uploadErrorResponses = {
	401: {
		description: "Unauthorized",
		content: { "application/json": { schema: ErrorResponseSchema } },
	},
	500: {
		description: "Server misconfigured",
		content: { "application/json": { schema: ErrorResponseSchema } },
	},
	503: {
		description: "Turret ingestion unavailable",
		content: { "application/json": { schema: ErrorResponseSchema } },
	},
};

export const turretSessionEventRoutes = sessionEventApp
	.openapi(
		createRoute({
			method: "post",
			path: "/turret/replay-session/{id}/blocked",
			middleware: [requireTurretOrigin, requireUpload] as const,
			request: {
				params: sessionParams,
				headers: authHeaders,
				body: {
					required: true,
					content: {
						"application/json": {
							schema: z
								.object({
									reason: z.string().optional(),
									message: z.string().optional(),
								})
								.openapi("TurretBlockedBody"),
						},
					},
				},
			},
			responses: {
				200: {
					description: "Mark capture blocked for replay session",
					content: {
						"application/json": { schema: OkResponseSchema },
					},
				},
				...uploadErrorResponses,
			},
		}),
		async (c) => {
			const env = c.env;
			const payload = c.get("upload");
			const sessionId = payload.sid;
			const body = c.req.valid("json");
			const reason = (body.reason ?? "rrweb_import_failed").slice(0, 64);
			const message = body.message ? body.message.slice(0, 512) : null;

			const now = Date.now();
			const db = makeTurretDb(env.TURRET_DB);

			await db
				.update(turretSessions)
				.set({
					captureBlocked: true,
					captureBlockedReason: message
						? `${reason}:${message}`
						: reason,
					updatedAt: new Date(now),
				})
				.where(eq(turretSessions.sessionId, sessionId));

			env.TURRET_ANALYTICS?.writeDataPoint({
				blobs: ["capture_blocked", payload.pv, reason],
				doubles: [1],
			});

			return c.json({ ok: true as const }, 200);
		}
	)
	.openapi(
		createRoute({
			method: "post",
			path: "/turret/replay-session/{id}/error",
			middleware: [requireTurretOrigin, requireUpload] as const,
			request: {
				params: sessionParams,
				headers: authHeaders,
				body: {
					required: true,
					content: {
						"application/json": {
							schema: z
								.object({
									ts: turretTimestampMsSchema,
									source: z.string().optional(),
									message: z.string().optional(),
									stack: z.string().optional(),
									fingerprint: z.string().optional(),
									extra: z
										.record(z.string(), z.unknown())
										.optional(),
								})
								.openapi("TurretErrorBody"),
						},
					},
				},
			},
			responses: {
				200: {
					description: "Report a client error for a replay session",
					content: {
						"application/json": { schema: OkResponseSchema },
					},
				},
				...uploadErrorResponses,
			},
		}),
		async (c) => {
			const env = c.env;
			const payload = c.get("upload");
			const sessionId = payload.sid;
			const body = c.req.valid("json");
			const now = Date.now();
			const db = makeTurretDb(env.TURRET_DB);

			let computedFingerprint = body.fingerprint || null;
			if (!computedFingerprint) {
				try {
					computedFingerprint = await fingerprintException({
						platform: "client",
						message: body.message,
						stack: body.stack,
					});
				} catch {
					computedFingerprint = null;
				}
			}

			await persistError(
				db,
				{
					sessionId,
					ts: new Date(body.ts),
					source: body.source ?? "client",
					message: body.message,
					stack: body.stack,
					fingerprint: computedFingerprint,
					extraJson: body.extra ? JSON.stringify(body.extra) : null,
				},
				now
			);

			env.TURRET_ANALYTICS?.writeDataPoint({
				blobs: ["client_error", payload.pv, body.source ?? "client"],
				doubles: [1],
			});

			return c.json({ ok: true as const }, 200);
		}
	)
	.openapi(
		createRoute({
			method: "post",
			path: "/turret/replay-session/{id}/chunk",
			middleware: [
				requireTurretOrigin,
				requireUpload,
				limitReplayChunk,
			] as const,
			request: {
				params: sessionParams,
				headers: authHeaders,
				body: {
					required: true,
					content: {
						"application/json": {
							schema: z
								.object(turretReplayChunkSchema.shape)
								.openapi("TurretChunkBody"),
						},
					},
				},
			},
			responses: {
				200: {
					description: "Upload a replay chunk",
					content: {
						"application/json": { schema: OkResponseSchema },
					},
				},
				400: {
					description: "Bad Request",
					content: {
						"application/json": { schema: ErrorResponseSchema },
					},
				},
				409: {
					description:
						"Sequence already committed with different content",
					content: {
						"application/json": { schema: ErrorResponseSchema },
					},
				},
				413: {
					description: "Payload too large",
					content: {
						"application/json": { schema: ErrorResponseSchema },
					},
				},
				...uploadErrorResponses,
			},
		}),
		async (c) => {
			const env = c.env;
			const payload = c.get("upload");
			const sessionId = payload.sid;
			const body = c.req.valid("json");

			const result = await commitReplayChunk(
				makeTurretDb(env.TURRET_DB),
				env.TURRET_REPLAY_BUCKET,
				sessionId,
				body,
				Date.now()
			);
			if (result === "conflict") {
				return c.json(
					{
						error: "Replay chunk already exists with different content.",
						code: "chunk_conflict",
					},
					409
				);
			}

			env.TURRET_ANALYTICS?.writeDataPoint({
				blobs: [
					"chunk",
					payload.pv,
					getRequestLocation(c.req.raw).colo ?? "",
				],
				doubles: [1, jsonBytes(body)],
			});

			return c.json({ ok: true as const }, 200);
		}
	)
	.openapi(
		createRoute({
			method: "post",
			path: "/turret/replay-session/{id}/feedback",
			middleware: [requireTurretOrigin, requireUpload] as const,
			request: {
				params: sessionParams,
				headers: authHeaders,
				body: {
					required: true,
					content: {
						"application/json": {
							schema: z
								.object(turretFeedbackBodySchema.shape)
								.openapi("TurretFeedbackBody"),
						},
					},
				},
			},
			responses: {
				200: {
					description: "Submit user feedback for a replay session",
					content: {
						"application/json": { schema: OkResponseSchema },
					},
				},
				...uploadErrorResponses,
			},
		}),
		async (c) => {
			const env = c.env;
			const payload = c.get("upload");
			const sessionId = payload.sid;
			const body = c.req.valid("json");
			const now = Date.now();
			const db = makeTurretDb(env.TURRET_DB);

			// Best-effort lookup for session metadata to denormalize user.
			let userId = "";
			let userEmail: string | null = null;
			try {
				const session = await db.query.turretSessions.findFirst({
					where: (t, ops) => ops.eq(t.sessionId, sessionId),
					columns: { userId: true, userEmail: true },
				});
				userId = session?.userId ?? "";
				userEmail = session?.userEmail ?? null;
			} catch {
				// ignore; keep defaults
			}

			if (!userId) {
				// Session should exist, but if not, fail closed.
				return c.json({ error: "Unauthorized" }, 401);
			}

			await db.insert(turretUserFeedback).values({
				id: crypto.randomUUID(),
				sessionId,
				userId,
				userEmail,
				ts: new Date(body.ts),
				url: body.url || null,
				kind: body.kind,
				message: body.message,
				contact: body.contact || null,
				extraJson: body.extra ? JSON.stringify(body.extra) : null,
				status: "open",
				// Kept: feedback doesn't expire with its session.
				expiresAt: null,
				createdAt: new Date(now),
				updatedAt: new Date(now),
			});

			env.TURRET_ANALYTICS?.writeDataPoint({
				blobs: ["user_feedback", payload.pv, body.kind],
				doubles: [1],
			});

			return c.json({ ok: true as const }, 200);
		}
	)
	.openapi(
		createRoute({
			method: "post",
			path: "/turret/replay-session/{id}/outcome",
			middleware: [requireTurretOrigin, requireUpload] as const,
			request: {
				params: sessionParams,
				headers: authHeaders,
				body: {
					required: true,
					content: {
						"application/json": {
							schema: z
								.object(turretOutcomeBodySchema.shape)
								.openapi("TurretOutcomeBody"),
						},
					},
				},
			},
			responses: {
				200: {
					description:
						"Record a product workflow event for a replay session",
					content: {
						"application/json": { schema: OkResponseSchema },
					},
				},
				401: uploadErrorResponses[401],
				503: uploadErrorResponses[503],
			},
		}),
		async (c) => {
			const payload = c.get("upload");
			const body = c.req.valid("json");
			// A missing session or an attempt owned by another session records
			// nothing; acknowledge so clients don't retry telemetry.
			await recordOutcomeEvent(
				makeTurretDb(c.env.TURRET_DB),
				payload.sid,
				body
			);
			c.env.TURRET_ANALYTICS?.writeDataPoint({
				blobs: ["workflow_outcome", body.workflow, body.event],
				doubles: [1],
			});
			return c.json({ ok: true as const }, 200);
		}
	);
