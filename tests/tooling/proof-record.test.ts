import assert from "node:assert/strict";
import test from "node:test";
import {
	addReview,
	deriveResult,
	evaluateProof,
	parseProofRecord,
	parseProofReview,
	PROOF_CHECK_DEFAULTS,
	PROOF_NOTE_BYTES_MAX,
	PROOF_REVIEW_FILE_BYTES_MAX,
	PROOF_REVIEWS_MAX,
} from "../../scripts/lib/proof.ts";
import type {
	CurrentProofRecord,
	ProofRecord,
	ProofReview,
	ProofStep,
} from "../../scripts/lib/proof.ts";

const commit = "c".repeat(40);
const tree = "d".repeat(40);
const nowIso = "2026-01-02T03:04:05.000Z";

function step(name: ProofStep["name"], status: ProofStep["status"]): ProofStep {
	return {
		name,
		command: ["pnpm", name],
		status,
		exitCode: status === "passed" ? 0 : null,
		durationMs: 10,
		logPath: null,
		logTail: "",
	};
}

function record(
	overrides: Partial<CurrentProofRecord> = {}
): CurrentProofRecord {
	return {
		schemaVersion: 2,
		tool: { name: "proof", version: "2.0.0" },
		commit,
		tree,
		result: "passed",
		startedAt: nowIso,
		finishedAt: nowIso,
		durationMs: 30,
		environment: {
			node: "v24",
			pnpm: "10",
			platform: "linux",
			arch: "x64",
		},
		steps: [
			step("install", "passed"),
			step("verify", "passed"),
			step("deploy", "passed"),
			step("e2e", "passed"),
		],
		reviews: [],
		...overrides,
	};
}

// A record `pnpm proof` wrote before the deploy step existed.
function v1Record(): ProofRecord {
	const { steps: _steps, ...fields } = record();
	return {
		...fields,
		schemaVersion: 1,
		tool: { name: "proof", version: "1.0.0" },
		steps: [
			step("install", "passed"),
			step("verify", "passed"),
			step("e2e", "passed"),
		],
	};
}

const review: ProofReview = {
	reviewer: "someone",
	kind: "human",
	verdict: "approve",
	summary: "Looks right.",
	at: nowIso,
};

test("proof records: the result is derived from the steps and validated on read", () => {
	assert.deepEqual(parseProofRecord(JSON.stringify(record())), record());
	assert.equal(
		deriveResult([
			step("install", "passed"),
			step("verify", "passed"),
			step("e2e", "skipped"),
		]),
		"passed"
	);
	for (const status of ["failed", "timed_out", "not_run"] as const) {
		assert.equal(
			deriveResult([
				step("install", "passed"),
				step("verify", status),
				step("e2e", "passed"),
			]),
			"failed"
		);
	}
	const failedVerify = record({
		steps: [
			step("install", "passed"),
			step("verify", "failed"),
			step("deploy", "not_run"),
			step("e2e", "not_run"),
		],
	});
	for (const [text, message] of [
		["not json", /not JSON/],
		[JSON.stringify(failedVerify), /result does not match/],
		[JSON.stringify({ ...record(), schemaVersion: 3 }), /schemaVersion/],
		// A current record must have the deploy step, a v1 record must not.
		[JSON.stringify({ ...v1Record(), schemaVersion: 2 }), /steps/],
		[JSON.stringify({ ...record(), schemaVersion: 1 }), /steps/],
		[JSON.stringify({ ...record(), tree: "HEAD" }), /tree/],
		[
			JSON.stringify(
				record({
					steps: [
						step("install", "passed"),
						step("deploy", "passed"),
						step("verify", "passed"),
						step("e2e", "passed"),
					],
				})
			),
			/in order/,
		],
		[
			JSON.stringify(
				record({
					steps: [
						step("install", "passed"),
						step("verify", "passed"),
						step("deploy", "skipped"),
						step("e2e", "passed"),
					],
				})
			),
			/only the e2e step may be skipped/,
		],
		[" ".repeat(PROOF_NOTE_BYTES_MAX + 1), /exceeds/],
	] as const) {
		assert.throws(() => parseProofRecord(text), message);
	}
	// Version 1 records still read, so --show works on older commits.
	assert.deepEqual(parseProofRecord(JSON.stringify(v1Record())), v1Record());
});

test("proof check: binds to commit and tree, rejects failures, skipped e2e and missing reviews", () => {
	const target = { commit, tree };
	assert.deepEqual(evaluateProof(record(), target, PROOF_CHECK_DEFAULTS), []);
	const reasons = (
		candidate: ProofRecord,
		options = PROOF_CHECK_DEFAULTS,
		against = target
	) => evaluateProof(candidate, against, options).join("\n");
	assert.match(
		reasons(record(), PROOF_CHECK_DEFAULTS, {
			commit: "e".repeat(40),
			tree,
		}),
		/not e{40}/
	);
	assert.match(
		reasons(record(), PROOF_CHECK_DEFAULTS, {
			commit,
			tree: "f".repeat(40),
		}),
		/tree d{40}/
	);
	const failed = record({
		result: "failed",
		steps: [
			step("install", "passed"),
			step("verify", "passed"),
			step("deploy", "timed_out"),
			step("e2e", "not_run"),
		],
	});
	assert.match(reasons(failed), /failed \(deploy timed_out\)/);
	// A passing v1 proof never built the deploy artifact.
	assert.match(reasons(v1Record()), /predates the deploy step/);
	assert.match(
		reasons(v1Record(), { allowSkippedE2e: true, requireReviewsCount: 0 }),
		/predates the deploy step/
	);
	const skipped = record({
		steps: [
			step("install", "passed"),
			step("verify", "passed"),
			step("deploy", "passed"),
			step("e2e", "skipped"),
		],
	});
	assert.match(reasons(skipped), /skipped e2e/);
	assert.equal(
		reasons(skipped, { allowSkippedE2e: true, requireReviewsCount: 0 }),
		""
	);
	const requireOne = { allowSkippedE2e: false, requireReviewsCount: 1 };
	assert.match(reasons(record(), requireOne), /0 approving review/);
	const rejected = addReview(record(), {
		...review,
		verdict: "changes_requested",
	});
	assert.match(reasons(rejected, requireOne), /0 approving review/);
	assert.equal(reasons(addReview(rejected, review), requireOne), "");
});

test("proof reviews: validated, bounded, and stamped when `at` is missing", () => {
	const { at: _at, ...withoutAt } = review;
	assert.deepEqual(
		parseProofReview(JSON.stringify(withoutAt), nowIso),
		review
	);
	assert.equal(
		parseProofReview(
			JSON.stringify({ ...review, at: "2025-05-05T00:00:00Z" }),
			nowIso
		).at,
		"2025-05-05T00:00:00Z"
	);
	for (const [text, message] of [
		["{", /not JSON/],
		[JSON.stringify({ ...review, kind: "bot" }), /kind/],
		[JSON.stringify({ ...review, verdict: "lgtm" }), /verdict/],
		[JSON.stringify({ ...review, reviewer: " " }), /reviewer/],
		[JSON.stringify({ ...review, extra: 1 }), /extra/],
		[JSON.stringify({ ...review, at: "yesterday" }), /at/],
		[" ".repeat(PROOF_REVIEW_FILE_BYTES_MAX + 1), /exceeds/],
	] as const) {
		assert.throws(() => parseProofReview(text, nowIso), message);
	}
	let full: ProofRecord = record();
	for (let index = 0; index < PROOF_REVIEWS_MAX; index++) {
		full = addReview(full, review);
	}
	assert.throws(() => addReview(full, review), /maximum/);
	assert.equal(parseProofRecord(JSON.stringify(full)).reviews.length, 32);
});
