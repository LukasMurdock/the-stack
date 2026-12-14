import assert from "node:assert/strict";
import test from "node:test";
import { Hono } from "hono";
import { z } from "zod";
import retention, { cron } from "../../crons/turret-retention";
import { isRecord } from "../../src/lib/isRecord";
import worker from "../../src/worker/index";
import type { Bindings } from "../../src/worker/index";
import { observeRequest } from "../../src/worker/observability/request";
import { recordWorkerError } from "../../src/worker/observability/turret";
import {
	fingerprintException,
	fingerprintHttp5xx,
} from "../../src/worker/turret/fingerprinting";
import {
	captureLogs,
	createObservabilityFixture,
	wideEvents,
} from "../helpers/observability-fixture";
import { testRouteLabel } from "../helpers/route-label";
import { readSqlRow } from "../helpers/sqlite-d1";

test("Cleanup emits completion, preserves failure, and never masks scheduled errors", async (t) => {
	const logs = captureLogs(t);
	const f = createObservabilityFixture();
	t.after(() => f.sqlite.close());
	assert.equal(cron, "0 * * * *");
	await retention(
		{ cron: "0 * * * *", scheduledTime: Date.now(), noRetry() {} },
		f.env,
		f.ctx
	);
	f.sqlite.exec("DROP TABLE turret_request_spans");
	await assert.rejects(
		retention(
			{ cron: "0 * * * *", scheduledTime: Date.now(), noRetry() {} },
			f.env,
			f.ctx
		),
		/Failed query/
	);
	const events = wideEvents(logs).filter(
		(event) => event.action === "turret.cleanup"
	);
	assert.equal(events.length, 2);
	assert.ok(events[1].error);
	assert.equal(f.spans[1].errors.length, 1);
});

test("Concurrent requests isolate shared bindings and replace invalid request IDs", async (t) => {
	const logs = captureLogs(t);
	const f = createObservabilityFixture();
	t.after(() => f.sqlite.close());
	const requests = ["one", "two"].map(
		(path) =>
			new Request(`http://localhost:4321/api/missing/${path}`, {
				headers: { "x-request-id": "invalid id" },
			})
	);
	const responses = await Promise.all(
		requests.map((request) => worker.fetch(request, f.env, f.ctx))
	);
	await f.flush();
	assert.equal(f.env.CORE_DB, f.db);
	assert.equal(f.env.TURRET_DB, f.db);
	const ids = responses.map((response) =>
		response.headers.get("x-request-id")
	);
	assert.equal(new Set(ids).size, 2);
	for (const id of ids) {
		assert.match(id ?? "", /^[0-9a-f-]{36}$/);
	}
	const events = wideEvents(logs).filter(
		(event) => event.action === "api.request"
	);
	assert.equal(events.length, 2);
	assert.ok(
		events.every((event) => isRecord(event.d1) && event.d1.queries === 0)
	);
	assert.equal(
		readSqlRow(
			f.sqlite,
			"SELECT count(*) AS n FROM turret_request_breadcrumbs"
		).n,
		2
	);
});

test("correlation is decoded once and invalid timestamps cannot discard errors or breadcrumbs", async (t) => {
	const logs = captureLogs(t);
	const f = createObservabilityFixture();
	t.after(() => f.sqlite.close());
	const app = new Hono<{ Bindings: Bindings }>();
	app.use("*", observeRequest);
	app.get("/api/example-error", (c) => {
		// Downstream header mutation must not change the correlation snapshot taken at entry.
		c.req.raw.headers.set("x-turret-replay-ts", "999");
		return c.json({ error: "failed" }, 500);
	});
	for (const [index, value] of [
		undefined,
		"",
		"NaN",
		"Infinity",
		"1e100",
		"8640000000000001",
		"-1",
		"1.5",
		"1000",
		"0",
	].entries()) {
		const requestId = `correlation-${index}`;
		const before = Date.now();
		const headers = new Headers({
			"x-request-id": requestId,
			"x-turret-session-id": "session",
		});
		if (value !== undefined) {
			headers.set("x-turret-replay-ts", value);
		}
		const response = await app.fetch(
			new Request("http://localhost:4321/api/example-error", {
				headers,
			}),
			{ ...f.env },
			f.ctx
		);
		assert.equal(response.status, 500);
		await f.flush();
		const error = f.sqlite
			.prepare(
				"SELECT ts, session_id FROM turret_session_errors WHERE json_extract(extra_json, '$.request_id') = ?"
			)
			.get(requestId);
		assert.ok(isRecord(error));
		const breadcrumb = f.sqlite
			.prepare(
				"SELECT ts, session_id FROM turret_request_breadcrumbs WHERE request_id = ?"
			)
			.get(requestId);
		assert.ok(isRecord(breadcrumb));
		assert.equal(error.ts, breadcrumb.ts);
		assert.equal(error.session_id, "session");
		assert.equal(breadcrumb.session_id, "session");
		if (value === "1000" || value === "0") {
			assert.equal(error.ts, Number(value));
		} else {
			assert.ok(
				Number(error.ts) >= before && Number(error.ts) <= Date.now()
			);
		}
	}
	assert.ok(!JSON.stringify(logs).includes("turret.error_capture_failed"));
});

test("worker capture bounds stored diagnostics without changing fingerprint input", async (t) => {
	const f = createObservabilityFixture();
	t.after(() => f.sqlite.close());
	// Leading whitespace puts meaningful fingerprint input beyond the storage limits.
	const error = new Error(" ".repeat(2000) + "failure");
	error.stack = " ".repeat(20_000) + "at example()";
	await recordWorkerError({
		pathTemplate: testRouteLabel("/api/example"),
		env: f.env,
		request: new Request("http://localhost:4321/api/example"),
		requestId: "long-error",
		correlation: { sessionId: null, replayTs: null, ts: 0 },
		kind: "exception",
		error,
	});
	const row = readSqlRow(
		f.sqlite,
		"SELECT ts, message, stack, fingerprint FROM turret_session_errors"
	);
	assert.equal(row.ts, 0);
	assert.equal(row.message, " ".repeat(2000));
	assert.equal(row.stack, " ".repeat(20_000));
	assert.equal(
		row.fingerprint,
		await fingerprintException({
			platform: "worker",
			message: error.message,
			stack: error.stack,
			method: "GET",
			pathTemplate: "/api/example",
		})
	);
});

test("request policy keeps metrics, trace names, breadcrumbs, and errors distinct", async (t) => {
	captureLogs(t);
	const f = createObservabilityFixture();
	t.after(() => f.sqlite.close());
	const categories: Array<string> = [];
	f.env.TURRET_METRICS = {
		writeDataPoint(point) {
			categories.push(
				z
					.string()
					.parse(
						z.object({ blobs: z.array(z.string()) }).parse(point)
							.blobs[6]
					)
			);
		},
	};
	const app = new Hono<{ Bindings: Bindings }>();
	app.use("*", observeRequest);
	app.all("*", (c) => c.json({ error: "Expected failure" }, 500));
	for (const [path, category, spanName, breadcrumb, error] of [
		["/api/organizations", "application", "api.request", true, true],
		["/api/auth/get-session", "auth", "auth.request", false, true],
		["/api/internal/turret/issues", "admin", "turret.admin", false, false],
		["/api/internal/example", "admin", "api.request", true, true],
		[
			"/api/turret/replay-session/session/error",
			"ingest",
			"turret.ingest",
			false,
			false,
		],
		[
			"/api/turret/session/session/chunk",
			"ingest",
			"turret.ingest",
			false,
			false,
		],
		["/api/turret/other", "ingest", "turret.ingest", false, true],
		["/api/turret/replay-session", "ingest", "turret.ingest", false, true],
		["/api/health", "health", "api.request", false, true],
		["/api/doc", "application", "api.request", false, true],
		["/api/scalar", "application", "api.request", false, true],
		["/api/throw", "application", "api.request", false, true],
		["/api/fail", "application", "api.request", false, true],
		["/api/health/example", "application", "api.request", true, true],
		["/api/authentication", "application", "api.request", true, true],
		["/api/internal/turretish/example", "admin", "api.request", true, true],
		["/outside", "application", "api.request", false, false],
	] as const) {
		const beforeErrors = f.sqlite
			.prepare("SELECT count(*) FROM turret_session_errors")
			.pluck()
			.get();
		const beforeBreadcrumbs = f.sqlite
			.prepare("SELECT count(*) FROM turret_request_breadcrumbs")
			.pluck()
			.get();
		const beforeSpans = f.spans.length;
		const response = await app.fetch(
			new Request(`http://localhost:4321${path}`),
			{ ...f.env },
			f.ctx
		);
		assert.equal(response.status, 500);
		await f.flush();
		assert.equal(categories.at(-1), category, path);
		assert.equal(f.spans[beforeSpans].name, spanName, path);
		assert.equal(
			f.sqlite
				.prepare("SELECT count(*) FROM turret_session_errors")
				.pluck()
				.get(),
			Number(beforeErrors) + Number(error),
			path
		);
		assert.equal(
			f.sqlite
				.prepare("SELECT count(*) FROM turret_request_breadcrumbs")
				.pluck()
				.get(),
			Number(beforeBreadcrumbs) + Number(breadcrumb),
			path
		);
	}
});

test("declared route labels group resource IDs and bound unmatched paths across telemetry", async (t) => {
	const logs = captureLogs(t);
	const f = createObservabilityFixture();
	t.after(() => f.sqlite.close());
	const labels: Array<string> = [];
	f.env.TURRET_METRICS = {
		writeDataPoint(point) {
			labels.push(z.string().parse(point?.blobs?.[5]));
		},
	};
	const app = new Hono<{ Bindings: Bindings }>();
	app.use("*", observeRequest);
	app.get("/api/organizations/:organizationId/members", (c) =>
		c.json({ error: "failure" }, 500)
	);
	app.get("/api/auth/*", (c) => c.json({ ok: true }));
	for (const path of [
		"/api/organizations/550e8400-e29b-41d4-a716-446655440000/members?token=secret",
		"/api/organizations/12345678-1234-4123-8123-123456789012/members",
		"/api/unmatched/private-user-id",
		"/api/auth/reset-password/private-token",
	]) {
		await app.fetch(
			new Request(`http://localhost:4321${path}`),
			{ ...f.env },
			f.ctx
		);
	}
	await f.flush();
	assert.deepEqual(labels, [
		"/api/organizations/:organizationId/members",
		"/api/organizations/:organizationId/members",
		"/api/*",
		"/api/auth/*",
	]);
	const errors = z
		.array(z.object({ fingerprint: z.string(), extra_json: z.string() }))
		.parse(
			f.sqlite
				.prepare(
					"SELECT fingerprint, extra_json FROM turret_session_errors ORDER BY created_at"
				)
				.all()
		);
	assert.equal(errors.length, 2);
	assert.equal(errors[0].fingerprint, errors[1].fingerprint);
	assert.equal(
		errors[0].fingerprint,
		await fingerprintHttp5xx({
			method: "GET",
			pathTemplate: testRouteLabel(labels[0]),
			status: 500,
		})
	);
	assert.deepEqual(
		f.spans.map((span) => span.attributes["http.route"]),
		labels
	);
	const events = wideEvents(logs).filter(
		(event) => event.action === "api.request"
	);
	assert.deepEqual(
		events.map((event) =>
			isRecord(event.route) ? event.route.pathTemplate : null
		),
		labels
	);
	assert.ok(!JSON.stringify(errors).includes("550e8400"));
	assert.ok(!JSON.stringify(errors).includes("token=secret"));
});
