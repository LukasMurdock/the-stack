import assert from "node:assert/strict";
import test from "node:test";
import {
	auth_account,
	auth_session,
	auth_user,
	auth_verification,
} from "../../src/bindings/d1/core/schema/better-auth";
import { createAuth } from "../../src/worker/auth";
import { testBindings } from "../helpers/worker";
import {
	assertBetterAuthSchemaCompatible,
	betterAuthSchemaProjection,
	drizzleAuthSchemaProjection,
} from "../../scripts/tooling/better-auth-schema-compatibility";

test("Better Auth runtime options match src/bindings/d1/core/schema/better-auth.ts", () => {
	const auth = createAuth(
		testBindings({
			APP_URL: "http://localhost:4321",
			APP_ENV: "local",
			PRODUCT_NAME: "Test App",
			EMAIL_TRANSPORT: "log",
			BETTER_AUTH_SECRET:
				"schema-check-secret-at-least-thirty-two-characters",
		})
	);
	const expected = betterAuthSchemaProjection(auth.options);
	const live = drizzleAuthSchemaProjection({
		auth_user,
		auth_session,
		auth_account,
		auth_verification,
	});
	assert.doesNotThrow(() => assertBetterAuthSchemaCompatible(expected, live));
});
