import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import { sql } from "drizzle-orm";
import { makeTurretDb } from "../../../bindings/d1/turret/db";
import { productErrors } from "../../../contracts/operation";
import { turretInvestigationExportSchema } from "../../../contracts/turret-investigation-export";
import { turretListPageSchema } from "../../../contracts/turret-pagination";
import {
	resolveTurretTimeRange,
	turretRangeDurations,
	turretTrendBucketSchema,
	turretTrendBuckets,
	turretTrendQuerySchema,
} from "../../../contracts/turret-time-range";
import { commandInput } from "../../../features/shared/context";
import type { Bindings } from "../../index";
import { buildInvestigationExport } from "../../turret/investigation-export";
import { playableReplay } from "../../turret/retention";
import {
	adminErrorResponseSchema,
	adminErrorResponses,
	requireInternalTurretAdmin,
} from "./_shared/admin-auth";
import {
	errorResponses,
	operationErrorHandler,
	validationHook,
} from "./_shared/operation-http";
import {
	IssueOccurrenceResponseSchema,
	issueExists,
	readIssue,
	readOccurrenceContext,
} from "./_shared/turret-issues-queries";

const issueDetailApp = new OpenAPIHono<{ Bindings: Bindings }>({
	defaultHook: validationHook,
});
issueDetailApp.onError(operationErrorHandler);

type IssueEventRow = {
	id: string;
	sessionId: string | null;
	ts: number | null;
	source: string | null;
	message: string | null;
	stack: string | null;
	fingerprint: string | null;
	extraJson: string | null;
	expiresAt: number | null;
	createdAt: number | null;
};

type ExportReportRow = {
	id: string;
	sessionId: string;
	ts: number;
	kind: string;
	message: string;
	url: string | null;
	replayAvailable: number;
};

function resolveExportFocus(
	context: Awaited<ReturnType<typeof readOccurrenceContext>>,
	report: ExportReportRow | null | undefined
) {
	if (context) {
		return { kind: "error" as const, context };
	}
	if (report) {
		return {
			kind: "report" as const,
			report: {
				...report,
				replayAvailable: Boolean(report.replayAvailable),
			},
		};
	}
	return null;
}

export const issueDetailRoutes = issueDetailApp
	.openapi(
		createRoute({
			method: "get",
			path: "/internal/turret/issue/{fingerprint}/trend",
			middleware: [requireInternalTurretAdmin] as const,
			request: {
				params: z.object({ fingerprint: z.string() }),
				query: turretTrendQuerySchema,
			},
			responses: {
				[productErrors.invalid_input.status]:
					errorResponses[productErrors.invalid_input.status],
				200: {
					description: "Get issue trend series",
					content: {
						"application/json": {
							schema: z
								.object({
									bucket: turretTrendBucketSchema,
									from: z.number(),
									to: z.number(),
									points: z.array(
										z
											.object({
												bucketStartMs: z.number(),
												count: z.number(),
											})
											.openapi("TurretIssueTrendPoint")
									),
								})
								.openapi("TurretIssueTrendResponse"),
						},
					},
				},
				...adminErrorResponses,
				404: {
					description: "Not Found",
					content: {
						"application/json": {
							schema: adminErrorResponseSchema,
						},
					},
				},
			},
		}),
		async (c) => {
			const env = c.env;
			const { fingerprint } = c.req.valid("param");
			const { from, to, bucket: bucketRaw } = c.req.valid("query");

			const now = Date.now();
			const {
				from: fromMs,
				to: toMs,
				bucket,
			} = commandInput(turretTrendQuerySchema.required(), {
				...resolveTurretTimeRange(
					{ from, to },
					now,
					turretRangeDurations["7d"]
				),
				bucket: bucketRaw,
			});
			const bucketMs = turretTrendBuckets[bucket];

			if (!(await issueExists(env, fingerprint))) {
				return c.json({ error: "Not Found" }, 404);
			}

			const stmt = `
		SELECT
			(CAST(ts / ? AS INTEGER) * ?) AS bucketStartMs,
			COUNT(*) AS count
		FROM turret_session_errors
		WHERE fingerprint = ?
			AND ts >= ? AND ts < ?
		GROUP BY bucketStartMs
		ORDER BY bucketStartMs ASC;
	`;
			const res = await env.TURRET_DB.prepare(stmt)
				.bind(bucketMs, bucketMs, fingerprint, fromMs, toMs)
				.all<{ bucketStartMs: number; count: number }>();
			const rows = res.results;

			const counts = new Map<number, number>();
			for (const r of rows) {
				const k = Number(r.bucketStartMs);
				const v = Number(r.count);
				if (Number.isFinite(k) && Number.isFinite(v)) {
					counts.set(k, v);
				}
			}

			const start = Math.floor(fromMs / bucketMs) * bucketMs;
			const end = Math.floor((toMs - 1) / bucketMs) * bucketMs;
			const points: Array<{ bucketStartMs: number; count: number }> = [];
			for (let t = start; t <= end; t += bucketMs) {
				points.push({ bucketStartMs: t, count: counts.get(t) ?? 0 });
			}

			return c.json({ bucket, from: fromMs, to: toMs, points }, 200);
		}
	)
	.openapi(
		createRoute({
			method: "get",
			path: "/internal/turret/issue/{fingerprint}/events",
			middleware: [requireInternalTurretAdmin] as const,
			request: {
				params: z.object({ fingerprint: z.string() }),
				query: z.object({
					...turretListPageSchema.shape,
				}),
			},
			responses: {
				[productErrors.invalid_input.status]:
					errorResponses[productErrors.invalid_input.status],
				200: {
					description: "List recent occurrences for an issue",
					content: {
						"application/json": {
							schema: z
								.object({
									events: z.array(
										z
											.object({
												id: z.string(),
												sessionId: z
													.string()
													.nullable(),
												ts: z.number(),
												source: z.string(),
												message: z.string().nullable(),
												stack: z.string().nullable(),
												fingerprint: z
													.string()
													.nullable(),
												extraJson: z
													.string()
													.nullable(),
												expiresAt: z
													.number()
													.nullable(),
												createdAt: z.number(),
											})
											.openapi("TurretIssueEvent")
									),
									limit: z.number(),
									offset: z.number(),
								})
								.openapi("TurretIssueEventsResponse"),
						},
					},
				},
				...adminErrorResponses,
				404: {
					description: "Not Found",
					content: {
						"application/json": {
							schema: adminErrorResponseSchema,
						},
					},
				},
			},
		}),
		async (c) => {
			const env = c.env;
			const { fingerprint } = c.req.valid("param");
			const { limit, offset } = c.req.valid("query");

			if (!(await issueExists(env, fingerprint))) {
				return c.json({ error: "Not Found" }, 404);
			}

			const stmt = `
		SELECT
			id,
			session_id AS sessionId,
			ts,
			source,
			message,
			stack,
			fingerprint,
			extra_json AS extraJson,
			expires_at AS expiresAt,
			created_at AS createdAt
		FROM turret_session_errors
		WHERE fingerprint = ?
		ORDER BY ts DESC
		LIMIT ? OFFSET ?;
	`;
			const res = await env.TURRET_DB.prepare(stmt)
				.bind(fingerprint, limit, offset)
				.all<IssueEventRow>();
			const rows = res.results;
			const events = rows.map((r) => ({
				id: String(r.id),
				sessionId:
					r.sessionId !== null && r.sessionId !== undefined
						? String(r.sessionId)
						: null,
				ts: Number(r.ts ?? 0),
				source: String(r.source ?? ""),
				message:
					r.message !== null && r.message !== undefined
						? String(r.message)
						: null,
				stack:
					r.stack !== null && r.stack !== undefined
						? String(r.stack)
						: null,
				fingerprint:
					r.fingerprint !== null && r.fingerprint !== undefined
						? String(r.fingerprint)
						: null,
				extraJson:
					r.extraJson !== null && r.extraJson !== undefined
						? String(r.extraJson)
						: null,
				expiresAt:
					r.expiresAt !== null && r.expiresAt !== undefined
						? Number(r.expiresAt)
						: null,
				createdAt: Number(r.createdAt ?? 0),
			}));

			return c.json({ events, limit, offset }, 200);
		}
	)
	.openapi(
		createRoute({
			method: "get",
			path: "/internal/turret/issue/{fingerprint}/event/{errorId}",
			middleware: [requireInternalTurretAdmin] as const,
			request: {
				params: z.object({
					fingerprint: z.string(),
					errorId: z.string(),
				}),
			},
			responses: {
				200: {
					description:
						"Get one issue occurrence with the evidence needed to investigate it",
					content: {
						"application/json": {
							schema: IssueOccurrenceResponseSchema,
						},
					},
				},
				...adminErrorResponses,
				404: {
					description: "Not Found",
					content: {
						"application/json": {
							schema: adminErrorResponseSchema,
						},
					},
				},
			},
		}),
		async (c) => {
			const { fingerprint, errorId } = c.req.valid("param");
			const context = await readOccurrenceContext(
				c.env.TURRET_DB,
				fingerprint,
				errorId,
				Date.now()
			);
			if (!context) {
				return c.json({ error: "Not Found" }, 404);
			}
			return c.json(context, 200);
		}
	)
	.openapi(
		createRoute({
			method: "get",
			path: "/internal/turret/issue/{fingerprint}/export",
			middleware: [requireInternalTurretAdmin] as const,
			request: {
				params: z.object({ fingerprint: z.string() }),
				query: z.object({
					// The occurrence or linked report to center on; defaults to the
					// representative occurrence, then the latest report.
					event: z.string().min(1).optional(),
					report: z.string().min(1).optional(),
				}),
			},
			responses: {
				200: {
					description:
						"Export an investigation's observed facts and evidence links",
					content: {
						"application/json": {
							schema: z
								.object(turretInvestigationExportSchema.shape)
								.openapi("TurretInvestigationExport"),
						},
					},
				},
				[productErrors.invalid_input.status]:
					errorResponses[productErrors.invalid_input.status],
				...adminErrorResponses,
				404: {
					description: "Issue or focused evidence not found",
					content: {
						"application/json": {
							schema: adminErrorResponseSchema,
						},
					},
				},
			},
		}),
		async (c) => {
			const env = c.env;
			const { fingerprint } = c.req.valid("param");
			const { event, report: reportId } = c.req.valid("query");
			const now = Date.now();
			const issue = await readIssue(env.TURRET_DB, fingerprint, now);
			if (!issue) {
				return c.json({ error: "Not Found" }, 404);
			}
			const db = makeTurretDb(env.TURRET_DB);

			const errorId = reportId
				? null
				: (event ?? issue.representativeErrorId);
			const context = errorId
				? await readOccurrenceContext(
						env.TURRET_DB,
						fingerprint,
						errorId,
						now
					)
				: null;
			if (errorId && !context) {
				return c.json({ error: "Not Found" }, 404);
			}
			const report = errorId
				? null
				: await db.get<ExportReportRow | undefined>(sql`
					SELECT fb.id, fb.session_id AS sessionId, fb.ts, fb.kind,
						fb.message, fb.url,
						${playableReplay("fb.session_id", now)} AS replayAvailable
					FROM turret_issue_feedback l
					JOIN turret_user_feedback fb ON fb.id = l.feedback_id
					WHERE l.fingerprint = ${fingerprint}
						AND (${reportId ?? null} IS NULL OR fb.id = ${reportId ?? null})
					ORDER BY fb.ts DESC, fb.id DESC LIMIT 1
				`);
			if (reportId && !report) {
				return c.json({ error: "Not Found" }, 404);
			}

			const exported = await buildInvestigationExport({
				db,
				appUrl: env.APP_URL,
				issue,
				focus: resolveExportFocus(context, report),
				now,
			});
			return c.json(turretInvestigationExportSchema.parse(exported), 200);
		}
	);
