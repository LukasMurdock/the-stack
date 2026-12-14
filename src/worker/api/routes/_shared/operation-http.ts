import { bodyLimit } from "hono/body-limit";
import type { Context, Env, MiddlewareHandler } from "hono";
import type { Hook } from "@hono/zod-openapi";
import type { Bindings } from "../../../index";
import { createAuth } from "../../../auth";
import { makeCoreDb } from "../../../../bindings/d1/core/db";
import {
	productErrorSchema,
	productErrors,
} from "../../../../contracts/operation";
import type { ProductErrorCode } from "../../../../contracts/operation";
import {
	ProductError,
	invalidInput,
} from "../../../../features/shared/context";
import type { OperationContext } from "../../../../features/shared/context";
import { requiredSameOrigin } from "./request-security";
import { isAdminRole } from "../../../../features/auth/policy";

export type OperationEnv = {
	Bindings: Bindings;
	Variables: { operation: OperationContext };
};

export const requireUser: MiddlewareHandler<OperationEnv> = async (c, next) => {
	c.header("Cache-Control", "no-store");
	if (
		!["GET", "HEAD", "OPTIONS"].includes(c.req.method) &&
		requiredSameOrigin(c.env.APP_URL, c.req.raw)
	) {
		throw new ProductError(
			"forbidden",
			"Use the application origin for this request."
		);
	}
	const session = await createAuth(c.env, c.executionCtx).api.getSession({
		headers: c.req.raw.headers,
	});
	if (!session?.user) {
		throw new ProductError("unauthorized", "Sign in to continue.");
	}
	c.set("operation", {
		db: makeCoreDb(c.env.CORE_DB),
		actor: {
			userId: session.user.id,
		},
	});
	await next();
};

// Account administration: an admin session on the application origin. Better
// Auth checks the same session again inside its admin endpoints.
export const requireAdmin: MiddlewareHandler<OperationEnv> = async (
	c,
	next
) => {
	c.header("Cache-Control", "no-store");
	if (requiredSameOrigin(c.env.APP_URL, c.req.raw)) {
		throw new ProductError(
			"forbidden",
			"Use the application origin for this request."
		);
	}
	const session = await createAuth(c.env, c.executionCtx).api.getSession({
		headers: c.req.raw.headers,
	});
	if (!session?.user) {
		throw new ProductError("unauthorized", "Sign in to continue.");
	}
	if (!isAdminRole(session.user.role)) {
		throw new ProductError(
			"forbidden",
			"Administrator access is required."
		);
	}
	c.set("operation", {
		db: makeCoreDb(c.env.CORE_DB),
		actor: { userId: session.user.id },
	});
	await next();
};

export function validationHook(
	result: Parameters<Hook<unknown, Env, string, Response | undefined>>[0]
) {
	if (!result.success) {
		throw invalidInput(result.error);
	}
}

export function operationErrorHandler<E extends Env>(
	error: Error,
	c: Context<E>
) {
	if (!(error instanceof ProductError)) {
		throw error;
	}
	const status = productErrors[error.code].status;
	if (error.fields) {
		return c.json(
			{
				error: {
					code: error.code,
					message: error.message,
					fields: error.fields,
				},
			},
			status
		);
	}
	return c.json(
		{
			error: {
				code: error.code,
				message: error.message,
			},
		},
		status
	);
}

type ErrorResponses = {
	[
		Definition in (typeof productErrors)[ProductErrorCode] as Definition["status"]
	]: {
		description: Definition["description"];
		content: { "application/json": { schema: typeof productErrorSchema } };
	};
};
type ErrorResponse<Code extends ProductErrorCode> = {
	description: (typeof productErrors)[Code]["description"];
	content: { "application/json": { schema: typeof productErrorSchema } };
};

function errorResponse<Code extends ProductErrorCode>(
	code: Code
): ErrorResponse<Code> {
	return {
		description: productErrors[code].description,
		content: { "application/json": { schema: productErrorSchema } },
	};
}

export const errorResponses = {
	[productErrors.unauthorized.status]: errorResponse("unauthorized"),
	[productErrors.forbidden.status]: errorResponse("forbidden"),
	[productErrors.not_found.status]: errorResponse("not_found"),
	[productErrors.invalid_input.status]: errorResponse("invalid_input"),
	[productErrors.request_too_large.status]:
		errorResponse("request_too_large"),
	[productErrors.conflict.status]: errorResponse("conflict"),
	[productErrors.rate_limited.status]: errorResponse("rate_limited"),
	[productErrors.unavailable.status]: errorResponse("unavailable"),
} satisfies ErrorResponses;

const REQUEST_BODY_BYTES_MAX = 16_384;
export const limitBody: MiddlewareHandler<OperationEnv> = bodyLimit({
	maxSize: REQUEST_BODY_BYTES_MAX,
	onError: () => {
		throw new ProductError(
			"request_too_large",
			"Request body is too large."
		);
	},
});
