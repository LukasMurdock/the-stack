import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import { makeTurretDb } from "../../../bindings/d1/turret/db";
import { productErrors } from "../../../contracts/operation";
import {
	turretIssuePatchSchema,
	turretIssuePrioritySchema,
	turretIssueSortSchema,
	turretIssueViewSchema,
} from "../../../contracts/turret";
import { turretListPageSchema } from "../../../contracts/turret-pagination";
import {
	resolveTurretTimeRange,
	turretRangeDurations,
	turretTimeRangeSchema,
} from "../../../contracts/turret-time-range";
import { ProductError, commandInput } from "../../../features/shared/context";
import type { Bindings } from "../../index";
import { patchIssue } from "../../turret/issues";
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
	IssueDetailResponseSchema,
	IssueSampleSchema,
	IssueStatusSchema,
	currentDeploymentId,
	isAdministrator,
	issueResolutionFields,
	listTurretIssues,
	readIssue,
} from "./_shared/turret-issues-queries";
import { issueDetailRoutes } from "./internal-turret-issue-detail";

const internalTurretIssuesApp = new OpenAPIHono<{ Bindings: Bindings }>({
	defaultHook: validationHook,
});
internalTurretIssuesApp.onError(operationErrorHandler);

export { internalTurretIssuesApp };

export const routes = internalTurretIssuesApp
	.openapi(
		createRoute({
			method: "get",
			path: "/internal/turret/issues",
			middleware: [requireInternalTurretAdmin] as const,
			request: {
				query: turretTimeRangeSchema
					.safeExtend({
						status: turretIssueViewSchema.optional(),
						sort: turretIssueSortSchema.optional(),
						// "me", "none", or an administrator's user ID.
						assignee: z.string().min(1).optional(),
						q: z.string().optional(),
						...turretListPageSchema.shape,
					})
					.openapi("TurretIssuesQuery"),
			},
			responses: {
				[productErrors.invalid_input.status]:
					errorResponses[productErrors.invalid_input.status],
				200: {
					description:
						"List issues (fingerprint groups) within a time range",
					content: {
						"application/json": {
							schema: z
								.object({
									issues: z.array(
										z
											.object({
												fingerprint: z.string(),
												status: IssueStatusSchema,
												title: z.string().nullable(),
												firstSeenAt: z.number(),
												lastSeenAt: z.number(),
												occurrences: z.number(),
												// Linked feedback reports in the window.
												reports: z.number(),
												// Occurrences in the equal-length window before this one.
												previousOccurrences: z.number(),
												sessionsAffected: z.number(),
												usersAffected: z.number(),
												priority:
													turretIssuePrioritySchema,
												assigneeId: z
													.string()
													.nullable(),
												...issueResolutionFields,
												sample: IssueSampleSchema,
											})
											.openapi("TurretIssueListItem")
									),
									limit: z.number(),
									offset: z.number(),
								})
								.openapi("TurretIssuesListResponse"),
						},
					},
				},
				...adminErrorResponses,
			},
		}),
		async (c) => {
			const {
				status: statusRaw,
				sort: sortRaw,
				assignee,
				q: qRaw,
				from,
				to,
				limit,
				offset,
			} = c.req.valid("query");
			const now = Date.now();
			const { from: fromMs, to: toMs } = commandInput(
				turretTimeRangeSchema.required(),
				resolveTurretTimeRange(
					{ from, to },
					now,
					turretRangeDurations["24h"]
				)
			);
			const issues = await listTurretIssues({
				db: c.env.TURRET_DB,
				adminId: c.get("turretAdminId"),
				view: statusRaw ?? "open",
				sort: sortRaw ?? "lastSeen",
				assignee,
				q: (qRaw ?? "").trim(),
				fromMs,
				toMs,
				limit,
				offset,
			});

			return c.json({ issues, limit, offset }, 200);
		}
	)
	.openapi(
		createRoute({
			method: "get",
			path: "/internal/turret/issue/{fingerprint}",
			middleware: [requireInternalTurretAdmin] as const,
			request: {
				params: z.object({
					fingerprint: z.string().openapi({ example: "v1:abc123" }),
				}),
			},
			responses: {
				200: {
					description: "Get issue detail",
					content: {
						"application/json": {
							schema: IssueDetailResponseSchema,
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

			const issue = await readIssue(
				env.TURRET_DB,
				fingerprint,
				Date.now()
			);
			if (!issue) {
				return c.json({ error: "Not Found" }, 404);
			}

			return c.json(
				{ issue, currentDeploymentId: currentDeploymentId(env) },
				200
			);
		}
	)
	.openapi(
		createRoute({
			method: "patch",
			path: "/internal/turret/issue/{fingerprint}",
			middleware: [requireInternalTurretAdmin] as const,
			request: {
				params: z.object({ fingerprint: z.string() }),
				body: {
					required: true,
					content: {
						"application/json": {
							schema: turretIssuePatchSchema.meta({
								id: "TurretIssueUpdate",
							}),
						},
					},
				},
			},
			responses: {
				200: {
					description: "Update issue triage state",
					content: {
						"application/json": {
							schema: IssueDetailResponseSchema,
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
			const body = c.req.valid("json");

			const now = Date.now();
			const actorId = c.get("turretAdminId");
			const deployment = currentDeploymentId(env);
			if (body.resolveIn === "next_deployment" && !deployment) {
				throw new ProductError(
					"invalid_input",
					"This runtime doesn't report its deployment, so the issue can only be resolved now.",
					{ resolveIn: "Resolve now instead." }
				);
			}
			if (
				body.assigneeId &&
				!(await isAdministrator(env, body.assigneeId))
			) {
				throw new ProductError(
					"invalid_input",
					"Assign issues to an administrator.",
					{ assigneeId: "Choose an administrator." }
				);
			}
			const updated = await patchIssue(
				makeTurretDb(env.TURRET_DB),
				fingerprint,
				body,
				actorId,
				deployment,
				now
			);
			if (!updated) {
				return c.json({ error: "Not Found" }, 404);
			}
			const issue = await readIssue(env.TURRET_DB, fingerprint, now);
			if (!issue) {
				return c.json({ error: "Not Found" }, 404);
			}

			return c.json(
				{ issue, currentDeploymentId: currentDeploymentId(env) },
				200
			);
		}
	)
	.route("/", issueDetailRoutes);
