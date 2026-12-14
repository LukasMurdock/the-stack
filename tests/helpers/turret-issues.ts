import type { TestContext } from "node:test";
import { hashPassword } from "better-auth/crypto";
import { z } from "zod";
import { api } from "../../src/worker/api";
import { createAuth } from "../../src/worker/auth";
import type { JsonValue } from "./json";
import { migratedSqlite } from "./migrations";
import { productFixture } from "./product";
import { testBindings } from "./worker";

export const issueResponse = z.object({
	issue: z.object({
		fingerprint: z.string(),
		status: z.enum(["open", "resolved", "ignored"]),
		title: z.string().nullable(),
		occurrencesTotal: z.number(),
		sessionsAffectedTotal: z.number(),
		firstSeenAt: z.number(),
		lastSeenAt: z.number(),
		resolvedAt: z.number().nullable(),
		regressedAt: z.number().nullable(),
		resolvedInVersionId: z.string().nullable(),
		usersAffectedTotal: z.number(),
		priority: z.enum(["high", "medium", "low"]),
		reportsTotal: z.number(),
		representativeErrorId: z.string().nullable(),
		deployments: z.array(
			z.object({
				deploymentId: z.string().nullable(),
				occurrences: z.number(),
				firstSeenAt: z.number(),
				lastSeenAt: z.number(),
			})
		),
		// Null for issues whose only evidence is feedback reports.
		sample: z.object({
			errorId: z.string().nullable(),
			sessionId: z.string().nullable(),
			source: z.string().nullable(),
			message: z.string().nullable(),
			ts: z.number().nullable(),
		}),
	}),
});

export async function createTurretIssuesFixture(t: TestContext) {
	const f = productFixture(migratedSqlite("core", "turret"));
	t.after(() => f.sqlite.close());
	const insert = f.sqlite.prepare(
		"INSERT INTO turret_session_errors (id, session_id, ts, source, message, fingerprint, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
	);
	function occurrence(id: string, fingerprint: string, ts: number) {
		insert.run(
			id,
			`${id}-session`,
			ts,
			`${id}-source`,
			`${id}-message`,
			fingerprint,
			ts
		);
	}
	const origin = "http://localhost:4321";
	const bindings = {
		CORE_DB: f.binding,
		TURRET_DB: f.binding,
		APP_URL: origin,
		APP_ENV: "local",
		TURRET_MODE: "off",
		BETTER_AUTH_SECRET: "integration-secret-at-least-thirty-two-characters",
		PRODUCT_NAME: "Test",
		EMAIL_TRANSPORT: "log",
		AUTH_SIGNUP_MODE: "open",
	};
	const env = testBindings({
		...bindings,
		CF_VERSION_METADATA: { id: "v-current", tag: "", timestamp: "" },
	});
	const unversioned = testBindings(bindings);
	f.sqlite.exec("UPDATE auth_user SET role='admin' WHERE id='owner'");
	const password = "Valid-test-password-123!";
	f.sqlite
		.prepare(
			"INSERT INTO auth_account (id, account_id, provider_id, user_id, password, updated_at) VALUES ('account', 'owner', 'credential', 'owner', ?, ?)"
		)
		.run(await hashPassword(password), Date.now());
	const signedIn = await createAuth(env).api.signInEmail({
		body: { email: "owner@example.test", password },
		headers: new Headers({ Origin: origin }),
	});
	function request(
		path: string,
		body?: JsonValue,
		authenticated = true,
		targetBindings = env,
		method = body === undefined ? "GET" : "PATCH"
	) {
		const headers = new Headers({
			Origin: origin,
			"Content-Type": "application/json",
		});
		if (authenticated) {
			headers.set("Authorization", `Bearer ${signedIn.token}`);
		}
		const init: RequestInit = { method, headers };
		if (body !== undefined) {
			init.body = JSON.stringify(body);
		}
		return api.request(
			`${origin}/internal/turret/${path}`,
			init,
			targetBindings,
			{ waitUntil() {}, passThroughOnException() {}, props: {} }
		);
	}
	function send(method: string, path: string, body?: JsonValue) {
		return request(path, body, true, env, method);
	}
	return { f, env, unversioned, occurrence, request, send };
}
