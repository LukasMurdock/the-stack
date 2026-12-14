import type { Bindings } from "../index";
import { OpenAPIHono } from "@hono/zod-openapi";
import { Scalar } from "@scalar/hono-api-reference";
import { createAuth } from "../auth";
import { routes as readinessRoutes } from "./routes/readiness";
import { routes as flagsRoutes } from "./routes/flags";
import { routes as rootRoutes } from "./routes/root";
import { routes as bootstrapRoutes } from "./routes/bootstrap";
import { routes as adminUserRoutes } from "./routes/admin-users";
import { routes as adminSignInLinkRoutes } from "./routes/admin-sign-in-link";
import { routes as adminEmailDeliveryRoutes } from "./routes/admin-email-delivery";
import { routes as internalTurretSummaryRoutes } from "./routes/internal-turret-summary";
import { routes as internalTurretRoutes } from "./routes/internal-turret";
import { routes as internalTurretFeaturesRoutes } from "./routes/internal-turret-features";
import { routes as internalTurretComplianceRoutes } from "./routes/internal-turret-compliance";
import { routes as internalTurretIssuesRoutes } from "./routes/internal-turret-issues";
import { routes as internalTurretIssueResolutionRoutes } from "./routes/internal-turret-issue-resolution";
import { routes as internalTurretOutcomesRoutes } from "./routes/internal-turret-outcomes";
import { routes as internalTurretFeedbackRoutes } from "./routes/internal-turret-feedback";
import { routes as turretRoutes } from "./routes/turret";
import { isAdminRole } from "../../features/auth/policy";

import { routes as organizationsRoutes } from "./routes/organizations";
import { routes as organizationMemberRoutes } from "./routes/organization-members";
import { routes as organizationInvitationRoutes } from "./routes/organization-invitations";
// example:start
import { routes as projectsRoutes } from "../../features/projects/http";
// example:end

const api = new OpenAPIHono<{ Bindings: Bindings }>();

// Capture the returned type so the client can infer routes.
const apiRoutes = api
	.route("/", rootRoutes)
	.route("/", readinessRoutes)
	.route("/", flagsRoutes)
	.route("/", organizationsRoutes)
	.route("/", organizationMemberRoutes)
	.route("/", organizationInvitationRoutes)
	// example:start
	.route("/", projectsRoutes)
	// example:end
	.route("/", bootstrapRoutes)
	.route("/", adminUserRoutes)
	.route("/", adminSignInLinkRoutes)
	.route("/", adminEmailDeliveryRoutes)
	.route("/", turretRoutes)
	.route("/", internalTurretSummaryRoutes)
	.route("/", internalTurretRoutes)
	.route("/", internalTurretFeaturesRoutes)
	.route("/", internalTurretComplianceRoutes)
	.route("/", internalTurretIssuesRoutes)
	.route("/", internalTurretIssueResolutionRoutes)
	.route("/", internalTurretOutcomesRoutes)
	.route("/", internalTurretFeedbackRoutes);

type OpenApiDoc = ReturnType<typeof api.getOpenAPIDocument>;

function filterOpenApiForNonAdmin(doc: OpenApiDoc): OpenApiDoc {
	const next: OpenApiDoc = doc;

	const hiddenPrefixes = ["/turret", "/internal/"];
	if (next.paths) {
		for (const p of Object.keys(next.paths)) {
			if (hiddenPrefixes.some((prefix) => p.startsWith(prefix))) {
				delete next.paths[p];
			}
		}
	}

	return next;
}

api.get("/doc", async (c) => {
	const env = c.env;
	const auth = createAuth(env, c.executionCtx);
	const session = await auth.api.getSession({ headers: c.req.raw.headers });
	const user = session?.user;
	const isAdmin = isAdminRole(user?.role);

	const doc = api.getOpenAPIDocument({
		openapi: "3.0.0",
		info: {
			title: "API",
			version: "1.0.0",
		},
	});

	return c.json(isAdmin ? doc : filterOpenApiForNonAdmin(doc), 200);
});

api.get(
	"/scalar",
	Scalar({
		url: "/api/doc",
		sources: [
			{ url: "/api/auth/open-api/generate-schema", title: "Auth" },
			{ url: "/api/doc", title: "API" },
			// Better Auth schema generation endpoint
		],
	})
);

export type ApiType = typeof apiRoutes;

export { api, apiRoutes };
