import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import type { SpawnSyncReturns } from "node:child_process";
import { once } from "node:events";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	watch,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after, before, describe } from "node:test";
import { parseProofRecord } from "../../scripts/lib/proof.ts";
import type { ProofRecord, ProofStep } from "../../scripts/lib/proof.ts";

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

// A record `pnpm proof` wrote before the deploy step existed.
function v1Record(commit: string, tree: string): ProofRecord {
	return {
		schemaVersion: 1,
		tool: { name: "proof", version: "1.0.0" },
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
			step("e2e", "passed"),
		],
		reviews: [],
	};
}

// The real `node scripts/proof.ts` against a tiny repository, with a fake
// pnpm on PATH so the steps finish in milliseconds.
const proofScript = path.join(process.cwd(), "scripts", "proof.ts");

const FAKE_PNPM = `#!/bin/sh
if [ "$1" = "--version" ]; then echo 10.0.0-fake; exit 0; fi
echo "$PWD $*" >> "$FAKE_PNPM_LOG"
echo "fake pnpm $*"
# Nothing ignored in the developer's checkout may reach the copy.
if [ -e .env ] || [ -e node_modules ]; then echo "reused local state"; exit 9; fi
if [ "$*" = "$FAKE_PNPM_FAIL" ]; then echo "boom"; exit 3; fi
if [ "$*" = "$FAKE_PNPM_HANG" ]; then sleep 60; fi
exit 0
`;

type Sandbox = {
	readonly repo: string;
	readonly scratch: string;
	readonly pnpmLog: string;
	readonly env: Record<string, string>;
};

function createSandbox(cleanups: Array<() => void>): Sandbox {
	const base = mkdtempSync(path.join(tmpdir(), "proof-test-"));
	cleanups.push(() => rmSync(base, { recursive: true, force: true }));
	const repo = path.join(base, "repo");
	const scratch = path.join(base, "tmp");
	const bin = path.join(base, "bin");
	for (const directory of [repo, scratch, bin]) {
		mkdirSync(directory);
	}
	writeFileSync(path.join(bin, "pnpm"), FAKE_PNPM);
	chmodSync(path.join(bin, "pnpm"), 0o755);
	const gitConfig = path.join(base, "gitconfig");
	writeFileSync(gitConfig, "");
	const env = {
		PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}`,
		TMPDIR: scratch,
		GIT_CONFIG_GLOBAL: gitConfig,
		GIT_CONFIG_NOSYSTEM: "1",
		GIT_AUTHOR_NAME: "Proof Test",
		GIT_AUTHOR_EMAIL: "proof@example.test",
		GIT_COMMITTER_NAME: "Proof Test",
		GIT_COMMITTER_EMAIL: "proof@example.test",
		FAKE_PNPM_LOG: path.join(base, "pnpm.log"),
		FAKE_PNPM_FAIL: "",
		FAKE_PNPM_HANG: "",
	};
	const git = (...args: Array<string>) =>
		execFileSync("git", args, {
			cwd: repo,
			env: { ...process.env, ...env },
		});
	git("init", "--quiet", "--initial-branch=main");
	writeFileSync(
		path.join(repo, ".gitignore"),
		".proof/\n.env\nnode_modules/\n"
	);
	writeFileSync(path.join(repo, "app.txt"), "hello\n");
	git("add", ".");
	git("commit", "--quiet", "-m", "initial");
	// Ignored local state that must not be copied.
	writeFileSync(path.join(repo, ".env"), "SECRET=1\n");
	mkdirSync(path.join(repo, "node_modules"));
	return { repo, scratch, pnpmLog: env.FAKE_PNPM_LOG, env };
}

function proof(
	sandbox: Sandbox,
	args: ReadonlyArray<string>,
	env: Record<string, string> = {}
) {
	return spawnSync(process.execPath, [proofScript, ...args], {
		cwd: sandbox.repo,
		encoding: "utf8",
		env: { ...process.env, ...sandbox.env, ...env },
		timeout: 60_000,
	});
}

function gitIn(sandbox: Sandbox, args: ReadonlyArray<string>, input?: string) {
	return execFileSync("git", args, {
		cwd: sandbox.repo,
		encoding: "utf8",
		input,
		stdio: ["pipe", "pipe", "pipe"],
		env: { ...process.env, ...sandbox.env },
	}).trim();
}

const e2eStatus = (proved: ProofRecord) =>
	proved.steps.find((entry) => entry.name === "e2e")?.status;

function shownRecord(sandbox: Sandbox): ProofRecord {
	const result = proof(sandbox, ["--show"]);
	assert.equal(result.status, 0, result.stderr);
	return parseProofRecord(result.stdout);
}

function waitForVerifyLog(logPath: string, timeoutMs: number): Promise<void> {
	const ready = () =>
		existsSync(logPath) &&
		readFileSync(logPath, "utf8").includes(" verify");
	if (ready()) {
		return Promise.resolve();
	}
	return new Promise<void>((resolve, reject) => {
		const watcher = watch(path.dirname(logPath), () => {
			if (ready()) {
				cleanup();
				resolve();
			}
		});
		const timer = setTimeout(() => {
			cleanup();
			reject(new Error("verify never started"));
		}, timeoutMs);
		const cleanup = () => {
			clearTimeout(timer);
			watcher.close();
		};
		if (ready()) {
			cleanup();
			resolve();
		}
	});
}

type BoundaryOutcome = {
	head: string;
	headTree: string;
	dirty: SpawnSyncReturns<string>;
	missing: SpawnSyncReturns<string>;
	passed: SpawnSyncReturns<string>;
	passedRecord: ProofRecord;
	verifyLogExists: boolean;
	pnpmCalls: Array<string>;
	scratchRealpath: string;
	passedCheck: SpawnSyncReturns<string>;
	skipped: SpawnSyncReturns<string>;
	skippedRecord: ProofRecord;
	rejectedSkippedCheck: SpawnSyncReturns<string>;
	allowedSkippedCheck: SpawnSyncReturns<string>;
	missingReviewCheck: SpawnSyncReturns<string>;
	addReviewResult: SpawnSyncReturns<string>;
	satisfiedReviewCheck: SpawnSyncReturns<string>;
	reviewedRecord: ProofRecord;
	failed: SpawnSyncReturns<string>;
	failedRecord: ProofRecord;
	failedCheck: SpawnSyncReturns<string>;
	undeployable: SpawnSyncReturns<string>;
	undeployableRecord: ProofRecord;
	undeployableCheck: SpawnSyncReturns<string>;
	v1Shown: ProofRecord;
	v1Check: SpawnSyncReturns<string>;
	reproved: SpawnSyncReturns<string>;
	tamperedCheck: SpawnSyncReturns<string>;
	scratchRemaining: Array<string>;
	worktreeCount: number;
};

describe("pnpm proof CLI boundaries", () => {
	const cleanups: Array<() => void> = [];
	let outcome: BoundaryOutcome | undefined;
	let sigtermCode: unknown;
	let sigtermScratch: Array<string> = [];
	let sigtermCheck: SpawnSyncReturns<string> | undefined;

	before(async () => {
		const sandbox = createSandbox(cleanups);
		const head = gitIn(sandbox, ["rev-parse", "HEAD"]);
		const headTree = gitIn(sandbox, ["rev-parse", "HEAD^{tree}"]);

		writeFileSync(path.join(sandbox.repo, "draft.txt"), "uncommitted\n");
		const dirty = proof(sandbox, []);
		rmSync(path.join(sandbox.repo, "draft.txt"));
		const missing = proof(sandbox, ["--check"]);

		const passed = proof(sandbox, []);
		const passedRecord = shownRecord(sandbox);
		const verifyLogExists = existsSync(
			path.join(sandbox.repo, ".proof", head, "verify.log")
		);
		const pnpmCalls = readFileSync(sandbox.pnpmLog, "utf8")
			.trim()
			.split("\n");
		const scratchRealpath = realpathSync(sandbox.scratch);
		const passedCheck = proof(sandbox, ["--check"]);

		const skipped = proof(sandbox, ["--skip-e2e"]);
		const skippedRecord = shownRecord(sandbox);
		const rejectedSkippedCheck = proof(sandbox, ["--check"]);
		const allowedSkippedCheck = proof(sandbox, [
			"--check",
			"--allow-skipped-e2e",
		]);

		const reviewFile = path.join(sandbox.scratch, "..", "review.json");
		writeFileSync(
			reviewFile,
			JSON.stringify({
				reviewer: "r",
				kind: "tool",
				verdict: "approve",
				summary: "ok",
			})
		);
		const reviewArgs = [
			"--check",
			"--allow-skipped-e2e",
			"--require-reviews",
			"1",
		];
		const missingReviewCheck = proof(sandbox, reviewArgs);
		const addReviewResult = proof(sandbox, ["--add-review", reviewFile]);
		const satisfiedReviewCheck = proof(sandbox, reviewArgs);
		const reviewedRecord = shownRecord(sandbox);

		const failed = proof(sandbox, [], { FAKE_PNPM_FAIL: "verify" });
		const failedRecord = shownRecord(sandbox);
		const failedCheck = proof(sandbox, ["--check"]);

		const undeployable = proof(sandbox, [], {
			FAKE_PNPM_FAIL: "check:deploy",
		});
		const undeployableRecord = shownRecord(sandbox);
		const undeployableCheck = proof(sandbox, ["--check"]);

		gitIn(
			sandbox,
			[
				"notes",
				"--ref=refs/notes/proof",
				"add",
				"--force",
				"--file=-",
				head,
			],
			JSON.stringify(v1Record(head, headTree))
		);
		const v1Shown = shownRecord(sandbox);
		const v1Check = proof(sandbox, ["--check"]);

		const reproved = proof(sandbox, []);
		const tampered = { ...shownRecord(sandbox), tree: "0".repeat(40) };
		gitIn(
			sandbox,
			[
				"notes",
				"--ref=refs/notes/proof",
				"add",
				"--force",
				"--file=-",
				head,
			],
			JSON.stringify(tampered)
		);
		const tamperedCheck = proof(sandbox, ["--check"]);

		outcome = {
			head,
			headTree,
			dirty,
			missing,
			passed,
			passedRecord,
			verifyLogExists,
			pnpmCalls,
			scratchRealpath,
			passedCheck,
			skipped,
			skippedRecord,
			rejectedSkippedCheck,
			allowedSkippedCheck,
			missingReviewCheck,
			addReviewResult,
			satisfiedReviewCheck,
			reviewedRecord,
			failed,
			failedRecord,
			failedCheck,
			undeployable,
			undeployableRecord,
			undeployableCheck,
			v1Shown,
			v1Check,
			reproved,
			tamperedCheck,
			scratchRemaining: readdirSync(sandbox.scratch),
			worktreeCount: gitIn(sandbox, ["worktree", "list"]).split("\n")
				.length,
		};

		const sigSandbox = createSandbox(cleanups);
		const child = spawn(process.execPath, [proofScript], {
			cwd: sigSandbox.repo,
			env: {
				...process.env,
				...sigSandbox.env,
				FAKE_PNPM_HANG: "verify",
			},
			stdio: "ignore",
		});
		const exited = once(child, "exit");
		await waitForVerifyLog(sigSandbox.pnpmLog, 30_000);
		child.kill("SIGTERM");
		[sigtermCode] = await exited;
		sigtermScratch = readdirSync(sigSandbox.scratch);
		sigtermCheck = proof(sigSandbox, ["--check"]);
	});

	after(() => {
		for (const cleanup of cleanups) {
			cleanup();
		}
	});

	test("pnpm proof at its boundary: refuses dirty trees, records, checks and cleans up", () => {
		assert.ok(outcome);
		assert.equal(outcome.dirty.status, 1, outcome.dirty.stdout);
		assert.match(outcome.dirty.stderr, /uncommitted or untracked changes/);
		assert.match(outcome.dirty.stderr, /draft\.txt/);
		assert.equal(outcome.missing.status, 1);
		assert.match(outcome.missing.stderr, /No proof for/);

		assert.equal(
			outcome.passed.status,
			0,
			outcome.passed.stderr + outcome.passed.stdout
		);
		assert.match(outcome.passed.stdout, /Proof PASSED/);
		assert.equal(outcome.passedRecord.commit, outcome.head);
		assert.equal(outcome.passedRecord.tree, outcome.headTree);
		assert.deepEqual(
			outcome.passedRecord.steps.map((entry) => entry.status),
			["passed", "passed", "passed", "passed"]
		);
		assert.equal(outcome.passedRecord.environment.pnpm, "10.0.0-fake");
		assert.match(outcome.passedRecord.steps[1].logTail, /fake pnpm verify/);
		assert.ok(outcome.verifyLogExists);
		assert.deepEqual(
			outcome.pnpmCalls.map((line) => line.split(" ").slice(1).join(" ")),
			["install --frozen-lockfile", "verify", "check:deploy", "test:e2e"]
		);
		for (const line of outcome.pnpmCalls) {
			assert.ok(
				line.startsWith(outcome.scratchRealpath),
				`ran outside the copy: ${line}`
			);
		}
		assert.equal(outcome.passedCheck.status, 0);

		assert.equal(outcome.skipped.status, 0, outcome.skipped.stderr);
		// Overwritten, not appended: the note is still one record.
		assert.equal(e2eStatus(outcome.skippedRecord), "skipped");
		assert.equal(outcome.rejectedSkippedCheck.status, 1);
		assert.match(outcome.rejectedSkippedCheck.stderr, /skipped e2e/);
		assert.equal(outcome.allowedSkippedCheck.status, 0);

		assert.equal(outcome.missingReviewCheck.status, 1);
		assert.equal(outcome.addReviewResult.status, 0);
		assert.equal(outcome.satisfiedReviewCheck.status, 0);
		assert.equal(e2eStatus(outcome.reviewedRecord), "skipped");

		assert.equal(outcome.failed.status, 1);
		assert.match(outcome.failed.stdout, /Proof FAILED/);
		assert.equal(outcome.failedRecord.result, "failed");
		assert.deepEqual(
			outcome.failedRecord.steps.map((entry) => [
				entry.status,
				entry.exitCode,
			]),
			[
				["passed", 0],
				["failed", 3],
				["not_run", null],
				["not_run", null],
			]
		);
		assert.equal(outcome.failedCheck.status, 1);

		// A commit that cannot build its deploy artifact has no passing proof,
		// and e2e does not run after it.
		assert.equal(outcome.undeployable.status, 1);
		assert.deepEqual(
			outcome.undeployableRecord.steps.map((entry) => [
				entry.name,
				entry.status,
			]),
			[
				["install", "passed"],
				["verify", "passed"],
				["deploy", "failed"],
				["e2e", "not_run"],
			]
		);
		assert.equal(outcome.undeployableCheck.status, 1);
		assert.match(outcome.undeployableCheck.stderr, /deploy failed/);

		// A schema 1 note, as older commits carry, shows but does not pass.
		assert.equal(outcome.v1Shown.schemaVersion, 1);
		assert.equal(outcome.v1Check.status, 1);
		assert.match(outcome.v1Check.stderr, /predates the deploy step/);

		assert.equal(outcome.reproved.status, 0);
		assert.equal(outcome.tamperedCheck.status, 1);
		assert.match(outcome.tamperedCheck.stderr, /tree 0{40}/);

		// Every temporary checkout was removed, and git forgot it.
		assert.deepEqual(outcome.scratchRemaining, []);
		assert.equal(outcome.worktreeCount, 1);
	});

	test("pnpm proof stops the step and removes the copy on SIGTERM", () => {
		assert.ok(sigtermCheck);
		assert.equal(sigtermCode, 143);
		assert.deepEqual(sigtermScratch, []);
		assert.equal(sigtermCheck.status, 1);
	});
});
