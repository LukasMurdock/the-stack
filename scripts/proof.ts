// `pnpm proof` verifies the committed HEAD, not the working tree: it refuses a
// dirty tree, checks HEAD out into a temporary detached worktree, runs
// `pnpm install --frozen-lockfile`, `pnpm verify`, `pnpm check:deploy` and
// `pnpm test:e2e` there, and records the outcome as a git note on the commit
// (refs/notes/proof).
//
// The deploy step builds the Worker `void deploy` would publish, offline. It
// runs before e2e: one build, so a commit that cannot deploy fails minutes
// sooner, and its dist/ output is separate from e2e's per-port build.
// `--check`, `--show` and `--add-review` read and extend that note.
//
// A detached `git worktree` rather than `git archive`: the copy is a real
// checkout of the commit, so tools that ask git (the build's commit stamp,
// tooling tests) see the proved SHA, and it shares the object store instead
// of copying it. Nothing untracked or ignored (node_modules, .wrangler, .env,
// dist) exists in it.

import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import {
	CommandError,
	isEntryPoint,
	parseBoundedInteger,
	parseCommandLine,
	runCli,
	UsageError,
} from "./lib/cli.ts";
import type { Command } from "./lib/cli.ts";
import {
	pnpmVersion,
	prepareRun,
	PROOF_LOG_DIRECTORY,
	repositoryRoot,
	runInCopy,
} from "./lib/proof-runner.ts";
import {
	addReview,
	checkProof,
	deriveResult,
	PROOF_NOTES_REF,
	PROOF_REVIEW_FILE_BYTES_MAX,
	PROOF_REVIEWS_MAX,
	PROOF_SCHEMA_VERSION,
	PROOF_TOOL_VERSION,
	parseProofReview,
	proofSummary,
	readProof,
	writeProof,
} from "./lib/proof.ts";
import type { CurrentProofRecord, ProofRecord } from "./lib/proof.ts";

export {
	PROOF_DEPLOY_TIMEOUT_MS,
	PROOF_E2E_TIMEOUT_MS,
	PROOF_INSTALL_TIMEOUT_MS,
	PROOF_LOG_DIRECTORY,
	PROOF_VERIFY_TIMEOUT_MS,
} from "./lib/proof-runner.ts";

export const PROOF_USAGE = `Usage: pnpm proof [--skip-e2e] [--keep]
       pnpm proof --check [rev] [--allow-skipped-e2e] [--require-reviews <n>]
       pnpm proof --show [rev]
       pnpm proof --add-review <file.json> [rev]

Without a mode, verifies the committed HEAD in a clean temporary checkout
(install, pnpm verify, pnpm check:deploy, pnpm test:e2e) and records the
result as a git note
under ${PROOF_NOTES_REF}. Refuses to run with uncommitted or untracked changes.
Logs go to ${PROOF_LOG_DIRECTORY}/<sha>/. pnpm ship pushes the note with the
commit (alone: git push origin ${PROOF_NOTES_REF}).

  --skip-e2e               Record e2e as skipped (--check rejects it by default).
  --keep                   Keep the temporary checkout and print its path.
  --check [rev]            Exit 0 only if rev (default HEAD) has a passing proof
                           of its exact tree, with the deploy step (proof
                           schema 2) and e2e run.
  --allow-skipped-e2e      With --check, accept a proof that skipped e2e.
  --require-reviews <n>    With --check, require n approving reviews (max ${PROOF_REVIEWS_MAX}).
  --show [rev]             Print rev's proof record.
  --add-review <file>      Append a review to rev's proof without rerunning it:
                           {"reviewer", "kind": "human"|"model"|"tool",
                            "verdict": "approve"|"changes_requested",
                            "summary", "at"?} (at most ${PROOF_REVIEW_FILE_BYTES_MAX} bytes).
  -h, --help               Show this help.`;

export type ProofOptions =
	| {
			readonly mode: "run";
			readonly skipE2e: boolean;
			readonly keep: boolean;
	  }
	| {
			readonly mode: "check";
			readonly rev: string;
			readonly allowSkippedE2e: boolean;
			readonly requireReviewsCount: number;
	  }
	| { readonly mode: "show"; readonly rev: string }
	| {
			readonly mode: "add-review";
			readonly rev: string;
			readonly reviewFile: string;
	  };

const PROOF_ARGS = {
	check: { type: "boolean" },
	show: { type: "boolean" },
	"add-review": { type: "string" },
	"skip-e2e": { type: "boolean" },
	keep: { type: "boolean" },
	"allow-skipped-e2e": { type: "boolean" },
	"require-reviews": { type: "string" },
	help: { type: "boolean", short: "h" },
} as const;
type ProofArgs = ReturnType<
	typeof parseCommandLine<typeof PROOF_ARGS>
>["values"];

const MODE_FLAGS = ["check", "show", "add-review"] as const;
const RUN_FLAGS = ["skip-e2e", "keep"] as const;
const CHECK_FLAGS = ["allow-skipped-e2e", "require-reviews"] as const;

// One mode per invocation; flags of another mode are usage errors, not ignored.
function selectMode(values: ProofArgs): ProofOptions["mode"] {
	const modes = MODE_FLAGS.filter(
		(flag) => values[flag] !== undefined && values[flag] !== false
	);
	if (modes.length > 1) {
		throw new UsageError(
			`Choose one of ${modes.map((mode) => `--${mode}`).join(", ")}.`
		);
	}
	const mode = modes.at(0) ?? "run";
	const runFlag = RUN_FLAGS.find((flag) => values[flag] !== undefined);
	if (mode !== "run" && runFlag !== undefined) {
		throw new UsageError(`--${runFlag} only applies when running a proof.`);
	}
	const checkFlag = CHECK_FLAGS.find((flag) => values[flag] !== undefined);
	if (mode !== "check" && checkFlag !== undefined) {
		throw new UsageError(`--${checkFlag} only applies with --check.`);
	}
	return mode;
}

export function parseProofOptions(
	argv: ReadonlyArray<string>
): Command<ProofOptions> {
	const { values, positionals } = parseCommandLine(argv, PROOF_ARGS);
	if (values.help === true) {
		return { kind: "help" };
	}
	const mode = selectMode(values);
	if (positionals.length > 1) {
		throw new UsageError(
			`Expected at most one rev, got: ${positionals.join(" ")}.`
		);
	}
	const rev = positionals[0] ?? "HEAD";
	if (rev === "") {
		throw new UsageError("rev must not be empty.");
	}
	switch (mode) {
		case "run":
			if (positionals.length > 0) {
				throw new UsageError(
					`A proof always runs on HEAD; got "${rev}". Check out the commit first.`
				);
			}
			return {
				kind: "run",
				options: {
					mode,
					skipE2e: values["skip-e2e"] === true,
					keep: values.keep === true,
				},
			};
		case "check": {
			const requireReviews = values["require-reviews"];
			const requireReviewsCount =
				requireReviews === undefined
					? 0
					: parseBoundedInteger(requireReviews, {
							name: "--require-reviews",
							min: 0,
							max: PROOF_REVIEWS_MAX,
						});
			const allowSkippedE2e = values["allow-skipped-e2e"] === true;
			return {
				kind: "run",
				options: { mode, rev, allowSkippedE2e, requireReviewsCount },
			};
		}
		case "show":
			return { kind: "run", options: { mode, rev } };
		case "add-review": {
			const reviewFile = values["add-review"];
			if (reviewFile === undefined || reviewFile === "") {
				throw new UsageError("--add-review needs a file.");
			}
			return { kind: "run", options: { mode, rev, reviewFile } };
		}
	}
}

async function runProof(skipE2e: boolean, keep: boolean): Promise<void> {
	const run = prepareRun();
	const pnpm = pnpmVersion(run.root);
	const startedAt = new Date();
	const startedMs = performance.now();
	const steps = await runInCopy(run, skipE2e, keep);
	if (steps === null) {
		// The copy is gone; keep the signal's exit code (130 or 143).
		process.stderr.write("Interrupted; no proof recorded.\n");
		process.exit();
	}
	const record: CurrentProofRecord = {
		schemaVersion: PROOF_SCHEMA_VERSION,
		tool: { name: "proof", version: PROOF_TOOL_VERSION },
		commit: run.target.commit,
		tree: run.target.tree,
		result: deriveResult(steps),
		startedAt: startedAt.toISOString(),
		finishedAt: new Date().toISOString(),
		durationMs: Math.round(performance.now() - startedMs),
		environment: {
			node: process.version,
			pnpm,
			platform: process.platform,
			arch: process.arch,
		},
		steps,
		reviews: [],
	};
	writeProof(record, run.root);
	const logs = path.relative(run.root, run.logDirectory);
	process.stdout.write(`\n${proofSummary(record)}\n`);
	process.stdout.write(
		`Logs: ${logs}/\nNote: ${PROOF_NOTES_REF} (pnpm ship pushes it with the commit)\n`
	);
	if (record.result !== "passed") {
		throw new CommandError("The proof failed; see the logs above.");
	}
}

function check(
	rev: string,
	allowSkippedE2e: boolean,
	requireReviewsCount: number
): void {
	const result = checkProof(
		rev,
		{ allowSkippedE2e, requireReviewsCount },
		repositoryRoot()
	);
	if (result.record !== null) {
		process.stdout.write(`${proofSummary(result.record)}\n`);
	}
	if (!result.ok) {
		throw new CommandError(result.reasons.join("\n"));
	}
	process.stdout.write(`Proof OK for ${result.target.commit}.\n`);
}

function readExisting(rev: string, root: string): ProofRecord {
	const read = readProof(rev, root);
	switch (read.kind) {
		case "missing":
			throw new CommandError(`No proof for ${read.target.commit}.`);
		case "invalid":
			throw new CommandError(read.error);
		case "found":
			return read.record;
	}
}

function readReviewFile(file: string): string {
	try {
		if (statSync(file).size > PROOF_REVIEW_FILE_BYTES_MAX) {
			throw new CommandError(
				`${file} exceeds ${PROOF_REVIEW_FILE_BYTES_MAX} bytes.`
			);
		}
		return readFileSync(file, "utf8");
	} catch (error: unknown) {
		if (error instanceof CommandError) {
			throw error;
		}
		throw new CommandError(`Cannot read ${file}: ${String(error)}`, {
			cause: error,
		});
	}
}

function addReviewTo(rev: string, reviewFile: string): void {
	const root = repositoryRoot();
	const record = readExisting(rev, root);
	const review = parseProofReview(
		readReviewFile(reviewFile),
		new Date().toISOString()
	);
	const updated = addReview(record, review);
	writeProof(updated, root);
	process.stdout.write(
		`Added a ${review.verdict} review by ${review.reviewer}.\n${proofSummary(updated)}\n`
	);
}

export async function proof(options: ProofOptions): Promise<void> {
	switch (options.mode) {
		case "run":
			return runProof(options.skipE2e, options.keep);
		case "check":
			return check(
				options.rev,
				options.allowSkippedE2e,
				options.requireReviewsCount
			);
		case "show":
			process.stdout.write(
				`${JSON.stringify(readExisting(options.rev, repositoryRoot()), null, "\t")}\n`
			);
			return;
		case "add-review":
			return addReviewTo(options.rev, options.reviewFile);
	}
}

if (isEntryPoint(import.meta.url)) {
	await runCli({
		usage: PROOF_USAGE,
		parse: () => parseProofOptions(process.argv.slice(2)),
		run: proof,
	});
}
