import assert from "node:assert/strict";
import test from "node:test";
import { z } from "zod";
import { readSqlRow } from "../helpers/sqlite-d1";
import {
	createTurretIssuesFixture,
	issueResponse,
} from "../helpers/turret-issues";

test("issue reports and ownership activity", async (t) => {
	const { f, occurrence, request, send } = await createTurretIssuesFixture(t);

	await t.test(
		"feedback reports become issue evidence through promotion and links",
		async () => {
			occurrence("triage-error", "triage", 100);
			const now = Date.now();
			f.sqlite
				.prepare(
					"INSERT INTO turret_sessions (session_id, started_at, user_id, policy_version, retention_expires_at, worker_version_id, created_at, updated_at) VALUES ('report-session', 0, 'reporter', 'v1', ?, 'v-current', 0, 0)"
				)
				.run(now + 60_000);
			const report = f.sqlite.prepare(
				"INSERT INTO turret_user_feedback (id, session_id, user_id, ts, kind, message, status, created_at, updated_at) VALUES (?, 'report-session', 'reporter', ?, 'bug', ?, 'open', 0, 0)"
			);
			report.run(
				"report-a",
				now - 1000,
				"\n  Checkout button does nothing\nDetails"
			);
			report.run("report-b", now - 500, "Totals look wrong");
			const read = async (fingerprint: string) =>
				issueResponse.parse(
					await (
						await request(
							`issue/${encodeURIComponent(fingerprint)}`
						)
					).json()
				).issue;
			const feedbackStatus = (id: string) =>
				readSqlRow(
					f.sqlite,
					`SELECT status FROM turret_user_feedback WHERE id='${id}'`
				).status;

			// The inbox reads a page, every status's count under the same
			// filters, and finds a report by its reporter or its id.
			f.sqlite
				.prepare(
					"UPDATE turret_user_feedback SET user_email = 'sam@example.test' WHERE id = 'report-b'"
				)
				.run();
			const inbox = async (query: string) => {
				const body = z
					.object({
						feedback: z.array(
							z.object({
								id: z.string(),
								replayAvailable: z.boolean(),
							})
						),
						counts: z.object({
							open: z.number(),
							triaged: z.number(),
							resolved: z.number(),
						}),
					})
					.parse(
						await (await request(`feedback?from=0&${query}`)).json()
					);
				return {
					ids: body.feedback.map(({ id }) => id),
					open: body.counts.open,
					triaged: body.counts.triaged,
				};
			};
			assert.deepEqual(await inbox("status=open&limit=1"), {
				ids: ["report-b"],
				open: 2,
				triaged: 0,
			});
			assert.deepEqual(await inbox("status=triaged"), {
				ids: [],
				open: 2,
				triaged: 0,
			});
			assert.deepEqual(await inbox("q=sam%40example"), {
				ids: ["report-b"],
				open: 1,
				triaged: 0,
			});
			assert.deepEqual((await inbox("id=report-a")).ids, ["report-a"]);
			// A report outlives its replay, and says so.
			const replay = async () =>
				z
					.object({
						feedback: z.array(
							z.object({ replayAvailable: z.boolean() })
						),
					})
					.parse(
						await (
							await request("feedback?from=0&id=report-a")
						).json()
					).feedback[0]?.replayAvailable;
			assert.equal(await replay(), false);
			f.sqlite
				.prepare(
					"UPDATE turret_sessions SET chunk_count = 1 WHERE session_id = (SELECT session_id FROM turret_user_feedback WHERE id = 'report-a')"
				)
				.run();
			assert.equal(await replay(), true);
			f.sqlite
				.prepare(
					"UPDATE turret_sessions SET chunk_count = 0 WHERE session_id = (SELECT session_id FROM turret_user_feedback WHERE id = 'report-a')"
				)
				.run();

			const promoted = await send("POST", "feedback/report-a/issue");
			assert.equal(promoted.status, 200);
			const { issueFingerprint } = z
				.object({ issueFingerprint: z.string() })
				.parse(await promoted.json());
			assert.equal(issueFingerprint, "report:report-a");
			// Promoting again addresses the same issue.
			assert.equal(
				(await send("POST", "feedback/report-a/issue")).status,
				200
			);
			let issue = await read(issueFingerprint);
			assert.equal(issue.title, "Checkout button does nothing");
			assert.equal(issue.occurrencesTotal, 0);
			assert.equal(issue.reportsTotal, 1);
			assert.equal(issue.usersAffectedTotal, 1);
			assert.equal(issue.sessionsAffectedTotal, 1);
			assert.equal(issue.representativeErrorId, null);
			assert.equal(issue.sample.errorId, null);
			assert.equal(feedbackStatus("report-a"), "triaged");

			// Reports attach to error issues too; unknown issues gain nothing.
			assert.equal(
				(
					await send("PUT", "feedback/report-b/issue", {
						issueFingerprint: "missing",
					})
				).status,
				404
			);
			assert.equal(feedbackStatus("report-b"), "open");
			assert.equal(
				(
					await send("PUT", "feedback/report-b/issue", {
						issueFingerprint: "triage",
					})
				).status,
				200
			);
			assert.equal((await read("triage")).reportsTotal, 1);
			const reports = z
				.object({
					reports: z.array(
						z.object({
							id: z.string(),
							issueFingerprint: z.string().nullable(),
							replayAvailable: z.boolean(),
						})
					),
				})
				.parse(
					await (await request("issue/triage/reports")).json()
				).reports;
			assert.deepEqual(reports, [
				{
					id: "report-b",
					issueFingerprint: "triage",
					replayAvailable: false,
				},
			]);
			const listed = z
				.object({
					issues: z.array(
						z.object({
							fingerprint: z.string(),
							title: z.string().nullable(),
							occurrences: z.number(),
							reports: z.number(),
						})
					),
				})
				.parse(
					await (
						await request(
							`issues?from=${now - 2000}&to=${now}&q=checkout`
						)
					).json()
				).issues;
			assert.deepEqual(listed, [
				{
					fingerprint: "report:report-a",
					title: "Checkout button does nothing",
					occurrences: 0,
					reports: 1,
				},
			]);

			// A report made after resolution disproves the fix; an earlier one doesn't.
			await request(`issue/${encodeURIComponent(issueFingerprint)}`, {
				status: "resolved",
			});
			const resolvedAt = (await read(issueFingerprint)).resolvedAt ?? 0;
			report.run("report-before", resolvedAt - 1, "Still broken");
			report.run("report-after", resolvedAt + 1, "Broken again");
			await send("PUT", "feedback/report-before/issue", {
				issueFingerprint,
			});
			assert.equal((await read(issueFingerprint)).status, "resolved");
			await send("PUT", "feedback/report-after/issue", {
				issueFingerprint,
			});
			issue = await read(issueFingerprint);
			assert.equal(issue.status, "open");
			assert.equal(issue.regressedAt, resolvedAt + 1);
			assert.equal(issue.reportsTotal, 3);

			// Linking moves a report; an issue without evidence disappears.
			for (const id of ["report-a", "report-before", "report-after"]) {
				assert.equal(
					(await send("DELETE", `feedback/${id}/issue`)).status,
					200
				);
			}
			assert.equal(
				(await request(`issue/${encodeURIComponent(issueFingerprint)}`))
					.status,
				404
			);
		}
	);

	await t.test(
		"ownership, notes and links record which administrator changed what",
		async () => {
			occurrence("owned-error", "owned", Date.now());
			const activity = async () =>
				z
					.object({
						activity: z.array(
							z.object({
								actorId: z.string(),
								kind: z.string(),
								detail: z.record(z.string(), z.unknown()),
							})
						),
					})
					.parse(await (await request("issue/owned/activity")).json())
					.activity.map(({ actorId, kind, detail }) => ({
						actorId,
						kind,
						detail,
					}));

			const assignees = z
				.object({
					assignees: z.array(z.object({ id: z.string() })),
					currentUserId: z.string(),
				})
				.parse(await (await request("assignees")).json());
			assert.deepEqual(
				assignees.assignees.map(({ id }) => id),
				["owner"]
			);
			assert.equal(assignees.currentUserId, "owner");
			assert.equal(
				(await request("issue/owned", { assigneeId: "editor" })).status,
				400
			);
			for (let i = 0; i < 2; i++) {
				assert.equal(
					(await request("issue/owned", { assigneeId: "owner" }))
						.status,
					200
				);
			}
			for (let i = 0; i < 2; i++) {
				await request("issue/owned", { status: "resolved" });
			}
			await request("issue/owned", { priority: "medium" });
			const mine = async (assignee: string) =>
				z
					.object({
						issues: z.array(z.object({ fingerprint: z.string() })),
					})
					.parse(
						await (
							await request(
								`issues?status=resolved&assignee=${assignee}`
							)
						).json()
					)
					.issues.some((i) => i.fingerprint === "owned");
			assert.equal(await mine("me"), true);
			assert.equal(await mine("none"), false);

			assert.equal(
				(await send("POST", "issue/owned/notes", { body: "  " }))
					.status,
				400
			);
			assert.equal(
				(await send("POST", "issue/missing/notes", { body: "Hi" }))
					.status,
				404
			);
			assert.equal(
				(
					await send("POST", "issue/owned/notes", {
						body: "Reproduced on Safari.",
					})
				).status,
				200
			);
			const url = "https://github.com/example/app/pull/42";
			for (const linkUrl of ["javascript:alert(1)", "not a url"]) {
				assert.equal(
					(await send("POST", "issue/owned/links", { url: linkUrl }))
						.status,
					400
				);
			}
			for (let i = 0; i < 2; i++) {
				assert.equal(
					(await send("POST", "issue/owned/links", { url })).status,
					200
				);
			}
			assert.equal(
				(await send("POST", "issue/missing/links", { url })).status,
				404
			);
			const links = issueResponse
				.extend({
					issue: issueResponse.shape.issue.extend({
						assigneeId: z.string().nullable(),
						links: z.array(
							z.object({ id: z.string(), url: z.string() })
						),
					}),
				})
				.parse(await (await request("issue/owned")).json()).issue;
			assert.equal(links.assigneeId, "owner");
			assert.deepEqual(
				links.links.map((link) => link.url),
				[url]
			);
			assert.equal(
				(await send("DELETE", `issue/owned/links/${links.links[0].id}`))
					.status,
				200
			);

			// Repeated values and links record nothing new; newest first.
			assert.deepEqual(await activity(), [
				{ actorId: "owner", kind: "link_removed", detail: { url } },
				{ actorId: "owner", kind: "link_added", detail: { url } },
				{
					actorId: "owner",
					kind: "note",
					detail: { body: "Reproduced on Safari." },
				},
				{
					actorId: "owner",
					kind: "status",
					detail: { status: "resolved", resolveIn: "now" },
				},
				{
					actorId: "owner",
					kind: "assignee",
					detail: { assigneeId: "owner" },
				},
			]);
		}
	);
});
