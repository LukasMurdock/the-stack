import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { checkDocumentation } from "../../scripts/tooling/check-documentation";

test("permanent documentation links resolve and cited pnpm scripts exist", () => {
	const repositoryRoot = path.resolve(import.meta.dirname, "../..");
	const issues = checkDocumentation(repositoryRoot);
	assert.deepEqual(
		issues,
		[],
		`Documentation drift detected:\n${issues.map((issue) => `- ${issue.file}: ${issue.message}`).join("\n")}`
	);
});
