import assert from "node:assert/strict";
import test from "node:test";
import { z } from "zod";
import { makeTurretDb } from "../../src/bindings/d1/turret/db";
import { persistError } from "../../src/worker/turret/errors";
import {
	createTurretIssuesFixture,
	issueResponse,
} from "../helpers/turret-issues";

test("issue deployments, impact views, occurrence context, and recovery", async (t) => {
	const { f, unversioned, occurrence, request } =
		await createTurretIssuesFixture(t);

	await t.test(
		"resolving for the next deployment expects only the serving deployment's occurrences",
		async () => {
			occurrence("deploy-first", "deploy", 100);
			f.sqlite
				.prepare(
					"INSERT INTO turret_sessions (session_id, started_at, user_id, policy_version, retention_expires_at, worker_version_id, created_at, updated_at) VALUES ('deploy-session', 0, 'user', 'v1', ?, 'v-current', 0, 0)"
				)
				.run(Date.now() + 60_000);
			const resolve = async (resolveIn?: string) =>
				issueResponse.parse(
					await (
						await request("issue/deploy", {
							status: "resolved",
							resolveIn,
						})
					).json()
				).issue;
			let stored = await resolve("next_deployment");
			assert.equal(stored.resolvedInVersionId, "v-current");
			const db = makeTurretDb(f.binding);
			const capture = (input: {
				sessionId?: string;
				deploymentId?: string | null;
			}) =>
				persistError(db, {
					sessionId: input.sessionId ?? null,
					deploymentId: input.deploymentId,
					ts: new Date(Date.now() + 1),
					source: "client",
					message: "recurred",
					fingerprint: "deploy",
				});
			// The fix hasn't shipped: the serving deployment still fails, whether
			// reported by the Worker or by a client session it served.
			await capture({ deploymentId: "v-current" });
			await capture({ sessionId: "deploy-session" });
			stored = issueResponse.parse(
				await (await request("issue/deploy")).json()
			).issue;
			assert.equal(stored.status, "resolved");
			assert.deepEqual(
				stored.deployments.map(({ deploymentId, occurrences }) => ({
					deploymentId,
					occurrences,
				})),
				[
					{ deploymentId: "v-current", occurrences: 2 },
					{ deploymentId: null, occurrences: 1 },
				]
			);

			await capture({ deploymentId: "v-next" });
			stored = issueResponse.parse(
				await (await request("issue/deploy")).json()
			).issue;
			assert.equal(stored.status, "open");
			assert.ok(stored.regressedAt);

			// An unknown deployment can't be ruled out.
			await resolve("next_deployment");
			await capture({ deploymentId: null });
			stored = issueResponse.parse(
				await (await request("issue/deploy")).json()
			).issue;
			assert.equal(stored.status, "open");

			stored = await resolve("next_deployment");
			assert.equal(stored.resolvedInVersionId, "v-current");
			stored = await resolve();
			assert.equal(stored.resolvedInVersionId, null);
			assert.equal(
				(await request("issue/deploy", { resolveIn: "now" })).status,
				400
			);
			const unknown = await request(
				"issue/deploy",
				{ status: "resolved", resolveIn: "next_deployment" },
				true,
				unversioned
			);
			assert.equal(unknown.status, 400);
			stored = issueResponse.parse(
				await (await request("issue/deploy")).json()
			).issue;
			assert.equal(stored.resolvedInVersionId, null);
		}
	);

	await t.test(
		"impact views separate new and escalating issues and sort by users or priority",
		async () => {
			const windowMs = 1_000_000;
			const from = 10 * windowMs;
			const to = from + windowMs;
			const session = f.sqlite.prepare(
				"INSERT INTO turret_sessions (session_id, started_at, user_id, policy_version, retention_expires_at, created_at, updated_at) VALUES (?, 0, ?, 'v1', 0, 0, 0)"
			);
			for (const [id, user] of [
				["impact-a1", "user-a"],
				["impact-a2", "user-a"],
				["impact-b", "user-b"],
				["impact-c", "user-c"],
			]) {
				session.run(id, user);
			}
			const error = f.sqlite.prepare(
				"INSERT INTO turret_session_errors (id, session_id, ts, source, message, fingerprint, created_at) VALUES (?, ?, ?, 'client', 'impact', ?, 0)"
			);
			const add = (
				fingerprint: string,
				count: number,
				start: number,
				sessions: Array<string>
			) => {
				for (let i = 0; i < count; i++) {
					error.run(
						`${fingerprint}-${start}-${i}`,
						sessions[i % sessions.length],
						start + i,
						fingerprint
					);
				}
			};
			// Doubled from one to ten, all from one user's two sessions.
			add("impact-escalating", 1, from - 100, ["impact-a1"]);
			add("impact-escalating", 10, from, ["impact-a1", "impact-a2"]);
			// Unchanged volume across three users.
			add("impact-steady", 10, from - 100, ["impact-a1"]);
			add("impact-steady", 10, from + 100, [
				"impact-a1",
				"impact-b",
				"impact-c",
			]);
			// First seen in this window, below the escalation minimum.
			add("impact-new", 2, from + 200, ["impact-b"]);
			await request("issue/impact-new", { priority: "high" });

			const list = async (query: string) =>
				z
					.object({
						issues: z.array(
							z.object({
								fingerprint: z.string(),
								firstSeenAt: z.number(),
								occurrences: z.number(),
								previousOccurrences: z.number(),
								sessionsAffected: z.number(),
								usersAffected: z.number(),
								priority: z.string(),
							})
						),
					})
					.parse(
						await (
							await request(
								`issues?from=${from}&to=${to}&${query}`
							)
						).json()
					)
					.issues.filter((i) => i.fingerprint.startsWith("impact-"));
			const fingerprints = async (query: string) =>
				(await list(query)).map((i) => i.fingerprint);

			assert.deepEqual(await fingerprints("status=escalating"), [
				"impact-escalating",
			]);
			assert.deepEqual(await fingerprints("status=new"), ["impact-new"]);
			assert.deepEqual(await fingerprints("sort=users"), [
				"impact-steady",
				"impact-escalating",
				"impact-new",
			]);
			assert.deepEqual(
				(await fingerprints("sort=priority"))[0],
				"impact-new"
			);
			const steady = (await list("sort=occurrences")).find(
				(i) => i.fingerprint === "impact-steady"
			);
			assert.deepEqual(steady, {
				fingerprint: "impact-steady",
				// First seen before the window, not at its first in-window occurrence.
				firstSeenAt: from - 100,
				occurrences: 10,
				previousOccurrences: 10,
				sessionsAffected: 3,
				usersAffected: 3,
				priority: "medium",
			});
			const escalating = issueResponse.parse(
				await (await request("issue/impact-escalating")).json()
			).issue;
			assert.equal(escalating.sessionsAffectedTotal, 2);
			assert.equal(escalating.usersAffectedTotal, 1);
		}
	);

	await t.test(
		"occurrence context selects playable replay and the nearest matching request",
		async () => {
			occurrence("other-issue-error", "samples", 1000);
			const now = Date.now();
			const session = f.sqlite.prepare(
				"INSERT INTO turret_sessions (session_id, started_at, user_id, policy_version, retention_expires_at, chunk_count, created_at, updated_at) VALUES (?, 0, 'user', 'v1', ?, 1, 0, 0)"
			);
			session.run("ctx-playable", now + 60_000);
			session.run("ctx-expired", now - 60_000);
			const error = f.sqlite.prepare(
				"INSERT INTO turret_session_errors (id, session_id, ts, source, message, fingerprint, extra_json, created_at) VALUES (?, ?, ?, ?, ?, 'ctx', ?, 0)"
			);
			error.run("ctx-1", "ctx-playable", 1000, "client", "boom", "{}");
			error.run(
				"ctx-2",
				"ctx-expired",
				2000,
				"client",
				"boom",
				"not json"
			);
			error.run(
				"ctx-3",
				null,
				3000,
				"worker",
				"boom",
				JSON.stringify({
					request_id: "req-ctx",
					ray_id: "ray-ctx",
					worker_version: "v2",
					method: "POST",
					path: "/api/things",
					status: "500",
				})
			);
			const breadcrumb = f.sqlite.prepare(
				"INSERT INTO turret_request_breadcrumbs (id, request_id, session_id, ts, method, path, status, duration_ms, expires_at, created_at) VALUES (?, 'req-ctx', ?, ?, 'POST', '/api/things', 500, 12, ?, 0)"
			);
			breadcrumb.run(
				"bc-other-session",
				"ctx-playable",
				3000,
				now + 60_000
			);
			breadcrumb.run("bc-far", null, 9000, now + 60_000);
			breadcrumb.run("bc-near", null, 3100, now + 60_000);
			f.sqlite
				.prepare(
					"INSERT INTO turret_request_spans (id, breadcrumb_id, ts, kind, duration_ms, expires_at, created_at) VALUES ('span-near', 'bc-near', 3050, 'd1', 4, ?, 0)"
				)
				.run(now + 60_000);

			const detail = issueResponse.parse(
				await (await request("issue/ctx")).json()
			).issue;
			assert.equal(detail.sample.errorId, "ctx-3");
			assert.equal(detail.representativeErrorId, "ctx-1");

			const occurrenceResponse = z.object({
				occurrence: z.object({
					id: z.string(),
					replayAvailable: z.boolean(),
					newerId: z.string().nullable(),
					olderId: z.string().nullable(),
					correlation: z.object({
						requestId: z.string().nullable(),
						rayId: z.string().nullable(),
						workerVersion: z.string().nullable(),
						method: z.string().nullable(),
						route: z.string().nullable(),
						status: z.number().nullable(),
					}),
				}),
				request: z.object({ id: z.string() }).nullable(),
				requestSpans: z.array(z.object({ id: z.string() })),
			});
			const read = async (id: string) =>
				occurrenceResponse.parse(
					await (await request(`issue/ctx/event/${id}`)).json()
				);
			const worker = await read("ctx-3");
			assert.equal(worker.occurrence.replayAvailable, false);
			assert.deepEqual(worker.occurrence.correlation, {
				requestId: "req-ctx",
				rayId: "ray-ctx",
				workerVersion: "v2",
				method: "POST",
				route: "/api/things",
				// A mistyped key is dropped without discarding the others.
				status: null,
			});
			assert.equal(worker.request?.id, "bc-near");
			assert.deepEqual(
				worker.requestSpans.map((span) => span.id),
				["span-near"]
			);
			assert.equal(worker.occurrence.newerId, null);
			assert.equal(worker.occurrence.olderId, "ctx-2");

			const expired = await read("ctx-2");
			assert.equal(expired.occurrence.replayAvailable, false);
			assert.equal(expired.occurrence.correlation.requestId, null);
			assert.equal(expired.request, null);

			const playable = await read("ctx-1");
			assert.equal(playable.occurrence.replayAvailable, true);
			assert.equal(playable.occurrence.olderId, null);
			assert.equal(playable.occurrence.newerId, "ctx-2");

			assert.equal(
				(await request("issue/samples/event/ctx-1")).status,
				404
			);
		}
	);

	await t.test(
		"recovery compares affected replay sessions before and after resolution",
		async () => {
			const now = Date.now();
			const session = f.sqlite.prepare(
				"INSERT INTO turret_sessions (session_id, started_at, user_id, policy_version, retention_expires_at, worker_version_id, created_at, updated_at) VALUES (?, ?, 'user', 'v1', ?, ?, 0, 0)"
			);
			const error = f.sqlite.prepare(
				"INSERT INTO turret_session_errors (id, session_id, ts, source, message, fingerprint, created_at) VALUES (?, ?, ?, 'client', 'recovering', ?, 0)"
			);
			// Half of ten sessions before resolution were affected.
			for (let i = 0; i < 10; i++) {
				session.run(
					`recovery-before-${i}`,
					now - 60_000,
					now + 60_000,
					"v-old"
				);
				if (i % 2 === 0) {
					error.run(
						`recovery-error-${i}`,
						`recovery-before-${i}`,
						now - 60_000,
						"recovering"
					);
				}
			}
			const recovery = async () =>
				z
					.object({
						recovery: z
							.object({
								before: z.object({
									sessions: z.number(),
									affected: z.number(),
								}),
								after: z.object({
									sessions: z.number(),
									affected: z.number(),
								}),
								verdict: z.string(),
								expectedAffected: z.number().nullable(),
							})
							.nullable(),
					})
					.parse(
						await (
							await request("issue/recovering/recovery")
						).json()
					).recovery;
			assert.equal(await recovery(), null);
			await request("issue/recovering", { status: "resolved" });
			f.sqlite
				.prepare(
					"UPDATE turret_issue_state SET resolved_at = ? WHERE fingerprint = 'recovering'"
				)
				.run(now - 30_000);
			const after = (id: string, version: string) =>
				session.run(id, now - 10_000, now + 60_000, version);

			// One clean session predicts half an affected one: not enough traffic.
			after("recovery-after-0", "v-new");
			let result = await recovery();
			assert.deepEqual(result?.before, { sessions: 10, affected: 5 });
			assert.equal(result?.verdict, "insufficient_traffic");
			assert.equal(result?.expectedAffected, 0.5);
			for (let i = 1; i < 6; i++) {
				after(`recovery-after-${i}`, "v-new");
			}
			result = await recovery();
			assert.equal(result?.verdict, "likely_fixed");
			assert.equal(result?.expectedAffected, 3);

			// Waiting for the next deployment, the old deployment's sessions
			// don't count toward recovery.
			f.sqlite
				.prepare(
					"UPDATE turret_issue_state SET resolved_in_version_id = 'v-new' WHERE fingerprint = 'recovering'"
				)
				.run();
			result = await recovery();
			assert.equal(result?.after.sessions, 0);
			assert.equal(result?.verdict, "insufficient_traffic");
		}
	);
});
