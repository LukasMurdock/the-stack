import { pageSchema } from "../../../contracts/pagination";
import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import {
	createOrganizationSchema,
	organizationResponseSchema,
	organizationsResponseSchema,
} from "../../../contracts/organizations";
import { resourceIdSchema } from "../../../contracts/operation";
import {
	errorResponses,
	requireUser,
	limitBody,
	operationErrorHandler,
	validationHook,
} from "./_shared/operation-http";
import type { OperationEnv } from "./_shared/operation-http";
import {
	createOrganization,
	getOrganization as loadOrganization,
	listOrganizations,
} from "../../../features/organizations/operations";

const app = new OpenAPIHono<OperationEnv>({ defaultHook: validationHook });
app.onError(operationErrorHandler);

const organizationParams = z.object({
	organizationId: resourceIdSchema,
});

const getOrganizations = createRoute({
	method: "get",
	path: "/organizations",
	middleware: [requireUser, limitBody] as const,
	request: { query: pageSchema },
	responses: {
		200: {
			description: "Success",
			content: {
				"application/json": {
					schema: organizationsResponseSchema,
				},
			},
		},
		...errorResponses,
	},
});

const postOrganizations = createRoute({
	method: "post",
	path: "/organizations",
	middleware: [requireUser, limitBody] as const,
	request: {
		body: {
			required: true,
			content: {
				"application/json": {
					schema: createOrganizationSchema,
				},
			},
		},
	},
	responses: {
		200: {
			description: "Success",
			content: {
				"application/json": {
					schema: organizationResponseSchema,
				},
			},
		},
		...errorResponses,
	},
});

const getOrganization = createRoute({
	method: "get",
	path: "/organizations/{organizationId}",
	middleware: [requireUser, limitBody] as const,
	request: { params: organizationParams },
	responses: {
		200: {
			description: "Success",
			content: {
				"application/json": {
					schema: organizationResponseSchema,
				},
			},
		},
		...errorResponses,
	},
});

export const routes = app
	.openapi(getOrganizations, async (c) => {
		const { rows, page } = await listOrganizations(
			c.get("operation"),
			c.req.valid("query")
		);
		return c.json({ organizations: rows, page }, 200);
	})
	.openapi(postOrganizations, async (c) =>
		c.json(
			{
				organization: await createOrganization(
					c.get("operation"),
					c.req.valid("json")
				),
			},
			200
		)
	)
	.openapi(getOrganization, async (c) =>
		c.json(
			{
				organization: await loadOrganization(
					c.get("operation"),
					c.req.valid("param").organizationId
				),
			},
			200
		)
	);
