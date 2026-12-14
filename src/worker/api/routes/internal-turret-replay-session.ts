import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import type { TypedResponse } from "hono";
import type { JSONParsed } from "hono/utils/types";
import { makeTurretDb } from "../../../bindings/d1/turret/db";
import { productErrors } from "../../../contracts/operation";
import {
	turretReplayChunkSchema,
	turretReplaySessionSpansGroupedResponseSchema,
	turretRequestBreadcrumbSchema,
	turretRequestSpanSchema,
} from "../../../contracts/turret";
import {
	turretBreadcrumbPageSchema,
	turretSpanPageSchema,
} from "../../../contracts/turret-pagination";
import { turretTimeRangeSchema } from "../../../contracts/turret-time-range";
import type { Bindings } from "../../index";
import { readRetainedReplay } from "../../turret/retention";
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
import { loadReplaySessionSpansGrouped } from "./_shared/session-spans";

export const TurretReplaySessionSchema = z.object({
	sessionId: z.string(),
	userId: z.string(),
	userEmail: z.string().nullable(),
	workerVersionId: z.string().nullable(),
	workerVersionTag: z.string().nullable(),
	workerVersionTimestamp: z.string().nullable(),
	rrwebStartTsMs: z.string().nullable(),
	rrwebLastTsMs: z.string().nullable(),
	startedAt: z.string(),
	endedAt: z.string().nullable(),
	initialUrl: z.string().nullable(),
	lastUrl: z.string().nullable(),
	journeyId: z.string().nullable(),
	userAgent: z.string().nullable(),
	country: z.string().nullable(),
	colo: z.string().nullable(),
	hasError: z.boolean(),
	captureBlocked: z.boolean(),
	captureBlockedReason: z.string().nullable(),
	errorCount: z.number(),
	chunkCount: z.number(),
	policyVersion: z.string(),
	retentionExpiresAt: z.string(),
	createdAt: z.string(),
	updatedAt: z.string(),
});

const replayErrorResponses = {
	...adminErrorResponses,
	404: {
		description: "Replay session not found or expired",
		content: { "application/json": { schema: adminErrorResponseSchema } },
	},
};

type ReplayChunkStreamResponse = Response &
	TypedResponse<
		JSONParsed<z.infer<typeof turretReplayChunkSchema>>,
		200,
		"json"
	>;

function isReplayChunkStreamResponse(
	response: Response
): response is ReplayChunkStreamResponse {
	return (
		response.status === 200 &&
		response.headers.get("Content-Type") === "application/json"
	);
}

const replaySessionApp = new OpenAPIHono<{ Bindings: Bindings }>({
	defaultHook: validationHook,
});
replaySessionApp.onError(operationErrorHandler);

export const replaySessionRoutes = replaySessionApp
	.openapi(
		createRoute({
			method: "get",
			path: "/internal/turret/replay-session/{id}/meta",
			middleware: [requireInternalTurretAdmin] as const,
			request: {
				params: z.object({
					id: z.string().openapi({ example: "<session-id>" }),
				}),
			},
			responses: {
				200: {
					description: "Get Turret replay session metadata",
					content: {
						"application/json": {
							schema: z
								.object({
									session: TurretReplaySessionSchema,
								})
								.openapi("TurretReplaySessionMetaResponse"),
						},
					},
				},
				...replayErrorResponses,
			},
		}),
		async (c) => {
			const { id: sessionId } = c.req.valid("param");
			const row = await readRetainedReplay(
				makeTurretDb(c.env.TURRET_DB),
				sessionId
			);
			if (!row) {
				return c.json({ error: "Not Found" }, 404);
			}
			return c.json({ session: row }, 200);
		}
	)
	.openapi(
		createRoute({
			method: "get",
			path: "/internal/turret/replay-session/{id}/chunks",
			middleware: [requireInternalTurretAdmin] as const,
			request: {
				params: z.object({
					id: z.string().openapi({ example: "<session-id>" }),
				}),
			},
			responses: {
				200: {
					description: "List replay chunks for a replay session",
					content: {
						"application/json": {
							schema: z
								.object({
									chunks: z.array(
										z.object({
											sessionId: z.string(),
											seq: turretReplayChunkSchema.shape
												.seq,
											r2Key: z.string(),
											size: z.number(),
											sha256: z.string().nullable(),
											createdAt: z.string(),
										})
									),
								})
								.openapi("TurretChunksResponse"),
						},
					},
				},
				...replayErrorResponses,
			},
		}),
		async (c) => {
			const { id: sessionId } = c.req.valid("param");
			const db = makeTurretDb(c.env.TURRET_DB);
			if (!(await readRetainedReplay(db, sessionId))) {
				return c.json({ error: "Not Found" }, 404);
			}
			const rows = await db.query.turretSessionChunks.findMany({
				where: (t, ops) => ops.eq(t.sessionId, sessionId),
			});
			return c.json({ chunks: rows }, 200);
		}
	)
	.openapi(
		createRoute({
			method: "get",
			path: "/internal/turret/replay-session/{id}/errors",
			middleware: [requireInternalTurretAdmin] as const,
			request: {
				params: z.object({
					id: z.string().openapi({ example: "<session-id>" }),
				}),
			},
			responses: {
				200: {
					description: "List errors for a replay session",
					content: {
						"application/json": {
							schema: z
								.object({
									errors: z.array(
										z.object({
											id: z.string(),
											sessionId: z.string().nullable(),
											ts: z.string(),
											source: z.string(),
											message: z.string().nullable(),
											stack: z.string().nullable(),
											fingerprint: z.string().nullable(),
											extraJson: z.string().nullable(),
											expiresAt: z.string().nullable(),
											createdAt: z.string(),
										})
									),
								})
								.openapi("TurretErrorsResponse"),
						},
					},
				},
				...replayErrorResponses,
			},
		}),
		async (c) => {
			const { id: sessionId } = c.req.valid("param");
			const db = makeTurretDb(c.env.TURRET_DB);
			if (!(await readRetainedReplay(db, sessionId))) {
				return c.json({ error: "Not Found" }, 404);
			}
			const rows = await db.query.turretSessionErrors.findMany({
				where: (t, ops) => ops.eq(t.sessionId, sessionId),
				orderBy: (t, ops) => [ops.asc(t.ts)],
			});
			return c.json({ errors: rows }, 200);
		}
	)
	.openapi(
		createRoute({
			method: "get",
			path: "/internal/turret/replay-session/{id}/breadcrumbs",
			middleware: [requireInternalTurretAdmin] as const,
			request: {
				params: z.object({
					id: z.string().openapi({ example: "<session-id>" }),
				}),
				query: turretTimeRangeSchema.safeExtend({
					...turretBreadcrumbPageSchema.shape,
				}),
			},
			responses: {
				[productErrors.invalid_input.status]:
					errorResponses[productErrors.invalid_input.status],
				200: {
					description:
						"List request breadcrumbs for a replay session",
					content: {
						"application/json": {
							schema: z
								.object({
									breadcrumbs: z.array(
										turretRequestBreadcrumbSchema
									),
									limit: z.number().optional(),
									offset: z.number().optional(),
								})
								.openapi("TurretBreadcrumbsResponse"),
						},
					},
				},
				...replayErrorResponses,
			},
		}),
		async (c) => {
			const { id: sessionId } = c.req.valid("param");
			const { from, to, limit, offset } = c.req.valid("query");
			const db = makeTurretDb(c.env.TURRET_DB);
			if (!(await readRetainedReplay(db, sessionId))) {
				return c.json({ error: "Not Found" }, 404);
			}
			const rows = await db.query.turretRequestBreadcrumbs.findMany({
				where: (t, ops) =>
					ops.and(
						ops.eq(t.sessionId, sessionId),
						from === undefined
							? undefined
							: ops.gte(t.ts, new Date(from)),
						to === undefined
							? undefined
							: ops.lt(t.ts, new Date(to))
					),
				orderBy: (t, ops) => [ops.asc(t.ts)],
				limit,
				offset,
			});
			return c.json({ breadcrumbs: rows, limit, offset }, 200);
		}
	)
	.openapi(
		createRoute({
			method: "get",
			path: "/internal/turret/replay-session/{id}/spans",
			middleware: [requireInternalTurretAdmin] as const,
			request: {
				params: z.object({
					id: z.string().openapi({ example: "<session-id>" }),
				}),
				query: z.object({
					...turretSpanPageSchema.shape,
				}),
			},
			responses: {
				[productErrors.invalid_input.status]:
					errorResponses[productErrors.invalid_input.status],
				200: {
					description:
						"List spans for all requests in a replay session",
					content: {
						"application/json": {
							schema: turretReplaySessionSpansGroupedResponseSchema,
						},
					},
				},
				...replayErrorResponses,
				500: {
					description: "Internal Server Error",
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
			const { id: sessionId } = c.req.valid("param");
			const { limit, offset } = c.req.valid("query");
			if (
				!(await readRetainedReplay(
					makeTurretDb(env.TURRET_DB),
					sessionId
				))
			) {
				return c.json({ error: "Not Found" }, 404);
			}
			const spansResult = await loadReplaySessionSpansGrouped({
				db: makeTurretDb(env.TURRET_DB),
				sessionId,
				limit,
				offset,
			});

			return c.json(
				{
					spansByBreadcrumbId: spansResult.spansByBreadcrumbId,
					limit,
					offset,
					hasMore: spansResult.hasMore,
				},
				200
			);
		}
	)
	.openapi(
		createRoute({
			method: "get",
			path: "/internal/turret/breadcrumb/{breadcrumbId}/spans",
			middleware: [requireInternalTurretAdmin] as const,
			request: {
				params: z.object({
					breadcrumbId: z
						.string()
						.openapi({ example: "<breadcrumb-id>" }),
				}),
			},
			responses: {
				200: {
					description: "List spans for a request",
					content: {
						"application/json": {
							schema: z
								.object({
									spans: z.array(turretRequestSpanSchema),
								})
								.openapi("TurretSpansResponse"),
						},
					},
				},
				...adminErrorResponses,
			},
		}),
		async (c) => {
			const { breadcrumbId } = c.req.valid("param");
			const db = makeTurretDb(c.env.TURRET_DB);
			const rows = await db.query.turretRequestSpans.findMany({
				where: (t, ops) => ops.eq(t.breadcrumbId, breadcrumbId),
				orderBy: (t, ops) => [ops.asc(t.createdAt)],
			});
			return c.json({ spans: rows }, 200);
		}
	)
	.openapi(
		createRoute({
			method: "get",
			path: "/internal/turret/replay-session/{id}/chunk/{seq}",
			middleware: [requireInternalTurretAdmin] as const,
			request: {
				params: z.object({
					id: z.string().openapi({ example: "<session-id>" }),
					seq: z
						.string()
						.regex(/^\d+$/, "Use a nonnegative integer sequence.")
						.transform(Number)
						.pipe(turretReplayChunkSchema.shape.seq)
						.openapi({ example: "0" }),
				}),
			},
			responses: {
				[productErrors.invalid_input.status]:
					errorResponses[productErrors.invalid_input.status],
				200: {
					description: "Get a specific chunk JSON",
					content: {
						"application/json": { schema: turretReplayChunkSchema },
					},
				},
				default: {
					description: "Chunk response",
				},
				...replayErrorResponses,
			},
		}),
		async (ctx) => {
			const { id: sessionId, seq } = ctx.req.valid("param");
			const db = makeTurretDb(ctx.env.TURRET_DB);
			if (!(await readRetainedReplay(db, sessionId))) {
				return ctx.json({ error: "Not Found" }, 404);
			}

			const chunk = await db.query.turretSessionChunks.findFirst({
				where: (t, ops) =>
					ops.and(ops.eq(t.sessionId, sessionId), ops.eq(t.seq, seq)),
			});
			if (!chunk) {
				return ctx.json({ error: "Not Found" }, 404);
			}

			const obj = await ctx.env.TURRET_REPLAY_BUCKET.get(chunk.r2Key);
			if (!obj) {
				return ctx.json({ error: "Not Found" }, 404);
			}

			const response = new Response(obj.body, {
				status: 200,
				headers: {
					"Content-Type": "application/json",
					"Cache-Control": "no-store",
				},
			});
			if (!isReplayChunkStreamResponse(response)) {
				throw new Error("Invariant violated: chunk response header.");
			}
			return response;
		}
	);
