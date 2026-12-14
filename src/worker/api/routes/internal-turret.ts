import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import { and, eq, gte, lt, or } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { literalContains } from "../../../bindings/d1/literal-search";
import { makeTurretDb } from "../../../bindings/d1/turret/db";
import { turretSessions } from "../../../bindings/d1/turret/schema";
import { productErrors } from "../../../contracts/operation";
import { turretHasErrorSchema } from "../../../contracts/turret";
import { turretListPageSchema } from "../../../contracts/turret-pagination";
import { turretTimeRangeSchema } from "../../../contracts/turret-time-range";
import type { Bindings } from "../../index";
import { retainedReplay } from "../../turret/retention";
import {
	adminErrorResponses,
	requireInternalTurretAdmin,
} from "./_shared/admin-auth";
import {
	errorResponses,
	operationErrorHandler,
	validationHook,
} from "./_shared/operation-http";
import { loadTurretDashboardStats } from "./_shared/turret-dashboard";
import {
	TurretReplaySessionSchema,
	replaySessionRoutes,
} from "./internal-turret-replay-session";

const internalTurretApp = new OpenAPIHono<{ Bindings: Bindings }>({
	defaultHook: validationHook,
});
internalTurretApp.onError(operationErrorHandler);

const WeeklyPointSchema = z.object({
	weekStartMs: z.number(),
	value: z.number(),
});

internalTurretApp.get(
	"/internal/turret/sessions",
	requireInternalTurretAdmin,
	(c) => {
		const query = new URL(c.req.url).search;
		return c.redirect(`/api/internal/turret/replay-sessions${query}`, 308);
	}
);
internalTurretApp.get(
	"/internal/turret/session/:id/meta",
	requireInternalTurretAdmin,
	(c) =>
		c.redirect(
			`/api/internal/turret/replay-session/${c.req.param("id")}/meta`,
			308
		)
);
internalTurretApp.get(
	"/internal/turret/session/:id/chunks",
	requireInternalTurretAdmin,
	(c) =>
		c.redirect(
			`/api/internal/turret/replay-session/${c.req.param("id")}/chunks`,
			308
		)
);
internalTurretApp.get(
	"/internal/turret/session/:id/chunk/:seq",
	requireInternalTurretAdmin,
	(c) =>
		c.redirect(
			`/api/internal/turret/replay-session/${c.req.param("id")}/chunk/${c.req.param("seq")}`,
			308
		)
);
internalTurretApp.get(
	"/internal/turret/session/:id/errors",
	requireInternalTurretAdmin,
	(c) =>
		c.redirect(
			`/api/internal/turret/replay-session/${c.req.param("id")}/errors`,
			308
		)
);
internalTurretApp.get(
	"/internal/turret/session/:id/breadcrumbs",
	requireInternalTurretAdmin,
	(c) => {
		const query = new URL(c.req.url).search;
		return c.redirect(
			`/api/internal/turret/replay-session/${c.req.param("id")}/breadcrumbs${query}`,
			308
		);
	}
);
internalTurretApp.get(
	"/internal/turret/session/:id/spans",
	requireInternalTurretAdmin,
	(c) => {
		const query = new URL(c.req.url).search;
		return c.redirect(
			`/api/internal/turret/replay-session/${c.req.param("id")}/spans${query}`,
			308
		);
	}
);

export { internalTurretApp };

export const routes = internalTurretApp
	.openapi(
		createRoute({
			method: "get",
			path: "/internal/turret/health",
			middleware: [requireInternalTurretAdmin] as const,
			responses: {
				200: {
					description: "Turret internal health check",
					content: {
						"application/json": {
							schema: z
								.object({
									ok: z.literal(true),
								})
								.openapi("HealthResponse"),
						},
					},
				},
				...adminErrorResponses,
			},
		}),
		async (c) => {
			// Quick sanity check that the binding exists.
			await c.env.TURRET_DB.prepare("SELECT 1").first();
			return c.json({ ok: true as const }, 200);
		}
	)
	.openapi(
		createRoute({
			method: "get",
			path: "/internal/turret/replay-sessions",
			middleware: [requireInternalTurretAdmin] as const,
			request: {
				query: turretTimeRangeSchema
					.safeExtend({
						hasError: turretHasErrorSchema.optional(),
						journeyId: z.string().optional(),
						q: z.string().optional(),
						...turretListPageSchema.shape,
					})
					.openapi("TurretReplaySessionsQuery"),
			},
			responses: {
				[productErrors.invalid_input.status]:
					errorResponses[productErrors.invalid_input.status],
				200: {
					description: "List Turret replay sessions",
					content: {
						"application/json": {
							schema: z
								.object({
									sessions: z.array(
										TurretReplaySessionSchema
									),
									limit: z.number(),
									offset: z.number(),
								})
								.openapi("TurretReplaySessionsResponse"),
						},
					},
				},
				...adminErrorResponses,
			},
		}),
		async (c) => {
			const { hasError, journeyId, q, from, to, limit, offset } =
				c.req.valid("query");

			const db = makeTurretDb(c.env.TURRET_DB);

			const filters: Array<SQL | undefined> = [retainedReplay()];
			const table = turretSessions;
			if (hasError) {
				filters.push(eq(table.hasError, true));
			}
			if (journeyId) {
				filters.push(eq(table.journeyId, journeyId));
			}
			if (q) {
				filters.push(
					or(
						literalContains(table.initialUrl, q.trim()),
						literalContains(table.lastUrl, q.trim())
					)
				);
			}
			if (from !== undefined) {
				filters.push(gte(table.startedAt, new Date(from)));
			}
			if (to !== undefined) {
				filters.push(lt(table.startedAt, new Date(to)));
			}

			const rows = await db.query.turretSessions.findMany({
				where: and(...filters),
				orderBy: (t, ops) => [ops.desc(t.startedAt)],
				limit,
				offset,
			});

			return c.json({ sessions: rows, limit, offset }, 200);
		}
	)
	.openapi(
		createRoute({
			method: "get",
			path: "/internal/turret/dashboard",
			middleware: [requireInternalTurretAdmin] as const,
			request: {
				query: z.object({ to: turretTimeRangeSchema.shape.to }),
			},
			responses: {
				200: {
					description: "Turret dashboard stats",
					content: {
						"application/json": {
							schema: z
								.object({
									usersWithRetainedReplays24h: z.number(),
									newUsers24h: z.number(),
									totalUsersNow: z.number(),
									totalUsersPrevWeek: z.number(),
									totalUsersDeltaPct: z.number().nullable(),
									seriesTotalUsersWeekly:
										z.array(WeeklyPointSchema),
									seriesNewUsersWeekly:
										z.array(WeeklyPointSchema),
									seriesNewUserRetentionWeeklyPct: z.array(
										z.object({
											weekStartMs: z.number(),
											value: z.number().nullable(),
										})
									),
									newUsersDeltaPctWoW: z.number().nullable(),
									retentionDeltaPctWoW: z.number().nullable(),
								})
								.openapi("TurretDashboardResponse"),
						},
					},
				},
				[productErrors.invalid_input.status]:
					errorResponses[productErrors.invalid_input.status],
				...adminErrorResponses,
			},
		}),
		async (c) => {
			const { to: toRaw } = c.req.valid("query");
			const stats = await loadTurretDashboardStats(
				c.env,
				toRaw ?? Date.now()
			);
			return c.json(stats, 200);
		}
	)
	.route("/", replaySessionRoutes);
