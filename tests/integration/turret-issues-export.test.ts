import assert from "node:assert/strict";
import test from "node:test";
import { z } from "zod";
import { createTurretIssuesFixture } from "../helpers/turret-issues";

test("an investigation export carries observed facts and evidence links without identifying people", async (t) => {
	const { f, env, occurrence, request } = await createTurretIssuesFixture(t);
	occurrence("ctx-1", "ctx", 1000);
	const now = Date.now();
	f.sqlite
		.prepare(
			"INSERT INTO turret_sessions (session_id, started_at, user_id, user_email, policy_version, retention_expires_at, chunk_count, created_at, updated_at) VALUES ('export-session', ?, 'export-user', 'person@example.test', 'v1', ?, 1, 0, 0)"
		)
		.run(now - 10_000, now + 60_000);
	f.sqlite
		.prepare(
			"INSERT INTO turret_session_errors (id, session_id, ts, source, message, stack, fingerprint, extra_json, created_at) VALUES ('export-error', 'export-session', ?, 'worker', 'Save failed', 'Error: Save failed\n    at save', 'exported', ?, 0)"
		)
		.run(
			now - 1000,
			JSON.stringify({
				request_id: "req-export",
				ray_id: "ray-export",
			})
		);
	f.sqlite
		.prepare(
			"INSERT INTO turret_request_breadcrumbs (id, request_id, session_id, ts, method, path, status, duration_ms, d1_queries_count, d1_queries_time_ms, expires_at, created_at) VALUES ('export-request', 'req-export', 'export-session', ?, 'POST', '/api/things', 500, 42, 3, 12, ?, 0)"
		)
		.run(now - 1001, now + 60_000);
	f.sqlite
		.prepare(
			"INSERT INTO turret_user_feedback (id, session_id, user_id, user_email, ts, kind, message, contact, status, created_at, updated_at) VALUES ('export-report', 'export-session', 'export-user', 'person@example.test', ?, 'bug', 'Saving does nothing', 'person@example.test', 'open', 0, 0)"
		)
		.run(now - 500);
	await request(
		"feedback/export-report/issue",
		{ issueFingerprint: "exported" },
		true,
		env,
		"PUT"
	);
	await request(
		"issue/exported/notes",
		{ body: "Started after the D1 migration." },
		true,
		env,
		"POST"
	);

	const response = await request("issue/exported/export");
	assert.equal(response.status, 200, await response.clone().text());
	const text = await response.clone().text();
	for (const personal of ["person@example.test", "export-user"]) {
		assert.equal(text.includes(personal), false, personal);
	}
	const exported = z
		.object({
			issue: z.object({
				url: z.string(),
				occurrences: z.number(),
				reports: z.number(),
				users: z.number(),
			}),
			focus: z.object({
				kind: z.literal("error"),
				message: z.string(),
				requestId: z.string(),
				request: z.object({
					status: z.number(),
					database: z.object({ queries: z.number() }),
				}),
			}),
			replay: z.object({ url: z.string() }),
			timeline: z.array(
				z.object({
					kind: z.string(),
					offsetMs: z.number(),
					focus: z.boolean(),
				})
			),
			reports: z.array(z.object({ message: z.string() })),
			notes: z.array(z.object({ body: z.string() })),
			notCaptured: z.array(z.string()),
		})
		.parse(await response.json());
	assert.equal(
		exported.issue.url,
		"http://localhost:4321/app/ts_admin/turret/issues/exported?event=export-error"
	);
	assert.deepEqual(
		[
			exported.issue.occurrences,
			exported.issue.reports,
			exported.issue.users,
		],
		[1, 1, 1]
	);
	assert.equal(exported.focus.message, "Save failed");
	assert.equal(exported.focus.request.status, 500);
	assert.equal(exported.focus.request.database.queries, 3);
	assert.equal(
		exported.replay.url,
		`http://localhost:4321/app/ts_admin/turret/replay-sessions/export-session?t=${now - 6000}`
	);
	assert.deepEqual(
		exported.timeline.map(({ kind, offsetMs, focus }) => [
			kind,
			offsetMs,
			focus,
		]),
		[
			["request", -1, true],
			["error", 0, true],
			["report", 500, false],
		]
	);
	assert.deepEqual(
		exported.reports.map(({ message }) => message),
		["Saving does nothing"]
	);
	assert.deepEqual(exported.notes, [
		{ body: "Started after the D1 migration." },
	]);
	assert.ok(exported.notCaptured.some((gap) => gap.includes("sampled")));
	assert.ok(exported.notCaptured.some((gap) => gap.includes("console")));

	const byReport = await request(
		"issue/exported/export?report=export-report"
	);
	assert.equal(byReport.status, 200);
	assert.equal(
		z
			.object({ focus: z.object({ kind: z.string() }) })
			.parse(await byReport.json()).focus.kind,
		"report"
	);
	for (const path of [
		"issue/exported/export?report=unlinked",
		"issue/exported/export?event=ctx-1",
		"issue/missing/export",
	]) {
		assert.equal((await request(path)).status, 404, path);
	}
});
