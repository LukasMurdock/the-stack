import assert from "node:assert/strict";
import test from "node:test";
import { getShortestPaths } from "xstate/graph";
import { turretIssueStatusSchema } from "../../src/contracts/turret";
import {
	issueEventForStatus,
	issueLifecycle,
	issueSourcesFor,
} from "../../src/worker/turret/issues";

test("issueLifecycle reaches every status and never regresses ignored issues", () => {
	const paths = getShortestPaths(issueLifecycle, {
		events: [
			{ type: "reopen" },
			{ type: "ignore" },
			{ type: "resolve" },
			{ type: "regression" },
		],
	});
	assert.deepEqual(paths.map((path) => path.state.value).sort(), [
		"ignored",
		"open",
		"resolved",
	]);

	// Regression only reopens resolved issues.
	assert.deepEqual(issueSourcesFor("open", { type: "regression" }), [
		"open",
		"resolved",
	]);
	const [ignoredAfterRegression] = issueLifecycle.transition(
		{ ...issueLifecycle.initialState, value: "ignored" },
		{ type: "regression" }
	);
	assert.equal(ignoredAfterRegression.value, "ignored");

	for (const target of turretIssueStatusSchema.options) {
		assert.deepEqual(issueSourcesFor(target, issueEventForStatus(target)), [
			...turretIssueStatusSchema.options,
		]);
	}
});
