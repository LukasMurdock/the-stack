import assert from "node:assert/strict";
import test from "node:test";
import fc from "fast-check";
import { assertTestCoverage, propertyTest } from "@xstate/test";
import type { TestSut } from "@xstate/test";
import { sql } from "drizzle-orm";
import { migratedSqlite } from "../helpers/migrations";
import { productFixture } from "../helpers/product";
import { makeTurretDb } from "../../src/bindings/d1/turret/db";
import { turretIssueStatusSchema } from "../../src/contracts/turret";
import type { TurretIssueStatus } from "../../src/contracts/turret";
import {
	issueLifecycle,
	patchIssue,
	reopenResolvedIssue,
} from "../../src/worker/turret/issues";
import type { IssueEvent } from "../../src/worker/turret/issues";

test("MBT: issueLifecycle matches real Turret D1 patchIssue and regression queries", async () => {
	const issueSut: TestSut<typeof issueLifecycle.initialState, IssueEvent> = {
		create: () => {
			const sqlite = migratedSqlite("core", "turret");
			const f = productFixture(sqlite);
			const db = makeTurretDb(f.binding);
			const fingerprint = "fp-mbt-1";
			let clock = 1_700_000_000_000;
			sqlite
				.prepare(
					"INSERT INTO turret_session_errors (id, session_id, ts, source, message, fingerprint, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
				)
				.run(
					"err-0",
					"sess-0",
					clock,
					"client",
					"Boom",
					fingerprint,
					clock
				);

			return {
				send: async (event) => {
					clock += 1000;
					switch (event.type) {
						case "reopen":
							await patchIssue(
								db,
								fingerprint,
								{ status: "open" },
								"owner",
								"v1",
								clock
							);
							return;
						case "ignore":
							await patchIssue(
								db,
								fingerprint,
								{ status: "ignored" },
								"owner",
								"v1",
								clock
							);
							return;
						case "resolve":
							await patchIssue(
								db,
								fingerprint,
								{ status: "resolved", resolveIn: "now" },
								"owner",
								"v1",
								clock
							);
							return;
						case "regression":
							await reopenResolvedIssue(
								db,
								fingerprint,
								new Date(clock),
								sql`'v2'`,
								clock
							);
							return;
					}
				},
				read: () => {
					const row = sqlite
						.prepare<
							[string],
							{
								status: TurretIssueStatus;
								resolved_at: number | null;
								regressed_at: number | null;
							}
						>(
							"SELECT status, resolved_at, regressed_at FROM turret_issue_state WHERE fingerprint = ?"
						)
						.get(fingerprint);
					if (!row) {
						return "open";
					}
					if (row.status === "resolved") {
						assert.ok(
							row.resolved_at !== null,
							"resolved issue must record resolved_at"
						);
						assert.equal(
							row.regressed_at,
							null,
							"resolved issue must clear regressed_at"
						);
					}
					return row.status;
				},
				dispose: () => {
					sqlite.close();
				},
			};
		},
		projectModel: (snapshot) =>
			turretIssueStatusSchema.parse(snapshot.value),
	};

	const { coverage } = await propertyTest(issueLifecycle, {
		seed: 11,
		numRuns: 30,
		events: {
			reopen: fc.constant({}),
			ignore: fc.constant({}),
			resolve: fc.constant({}),
			regression: fc.constant({}),
		},
		sut: issueSut,
	});
	assertTestCoverage(coverage, { states: 1, transitions: 1 });
});
