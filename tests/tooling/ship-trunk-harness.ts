import { execFileSync, spawnSync } from "node:child_process";
import type { SpawnSyncReturns } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type test from "node:test";
import type { ReleaseIo } from "../../scripts/ci-wait.ts";
import {
	parseProofRecord,
	PROOF_NOTES_REF,
	resolveTarget,
	writeProof,
} from "../../scripts/lib/proof.ts";
import type {
	CurrentProofRecord,
	ProofRecord,
	ProofStep,
} from "../../scripts/lib/proof.ts";
import { LIVE_WAIT_TIMEOUT_MS_DEFAULT } from "../../scripts/ship.ts";
import type { TrunkShipOptions } from "../../scripts/ship.ts";

const SHIP_SCRIPT = path.resolve(import.meta.dirname, "../../scripts/ship.ts");
const GIT_TIMEOUT_MS = 30_000;

export const nowIso = "2026-01-02T03:04:05.000Z";
export const config = {
	vars: {
		APP_URL: "https://app.test.dev/",
		ADMIN_EMAIL: "admin@app.test.dev",
	},
};
export const trunk: TrunkShipOptions = {
	mode: "trunk",
	requireReviewsCount: 0,
	dryRun: false,
	liveTimeoutMs: LIVE_WAIT_TIMEOUT_MS_DEFAULT,
};

export type ReadinessPayload = {
	readonly ok?: boolean;
	readonly email?: {
		readonly delivery: string;
		readonly transport: string;
		readonly lastSend: {
			readonly outcome: string;
			readonly atMs: number;
			readonly code: string;
		};
	};
};

export function git(cwd: string, ...args: Array<string>): string {
	return execFileSync("git", args, {
		cwd,
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
		timeout: GIT_TIMEOUT_MS,
	}).trim();
}

function configure(repo: string): void {
	git(repo, "config", "user.name", "Test");
	git(repo, "config", "user.email", "test@example.com");
	git(repo, "config", "commit.gpgsign", "false");
}

export function commitFile(repo: string, name: string, text: string): string {
	writeFileSync(path.join(repo, name), text);
	git(repo, "add", name);
	git(repo, "commit", "--quiet", "-m", `Add ${name}`);
	return git(repo, "rev-parse", "HEAD");
}

export function step(
	name: ProofStep["name"],
	status: ProofStep["status"]
): ProofStep {
	return {
		name,
		command: ["pnpm", name],
		status,
		exitCode: status === "passed" ? 0 : 1,
		durationMs: 10,
		logPath: null,
		logTail: "",
	};
}

export function prove(
	repo: string,
	rev: string,
	overrides: Partial<CurrentProofRecord> = {}
): void {
	const target = resolveTarget(rev, repo);
	writeProof(
		{
			schemaVersion: 2,
			tool: { name: "proof", version: "2.0.0" },
			commit: target.commit,
			tree: target.tree,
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
		},
		repo
	);
}

export type Repos = {
	readonly directory: string;
	readonly origin: string;
	readonly work: string;
	readonly base: string;
	readonly head: string;
};

// origin/main at `base`; the checkout one proved commit (`head`) ahead.
export function setup(t: test.TestContext): Repos {
	const directory = mkdtempSync(path.join(tmpdir(), "stack-ship-trunk-"));
	t.after(() => rmSync(directory, { recursive: true, force: true }));
	const origin = path.join(directory, "origin.git");
	const work = path.join(directory, "work");
	git(directory, "init", "--quiet", "--bare", "-b", "main", origin);
	git(directory, "init", "--quiet", "-b", "main", work);
	configure(work);
	git(work, "remote", "add", "origin", origin);
	const base = commitFile(work, "a.txt", "a\n");
	git(work, "push", "--quiet", "origin", "main");
	const head = commitFile(work, "b.txt", "b\n");
	prove(work, "HEAD");
	return { directory, origin, work, base, head };
}

export function cloneOf(repos: Repos, name: string): string {
	const clone = path.join(repos.directory, name);
	git(repos.directory, "clone", "--quiet", repos.origin, clone);
	configure(clone);
	return clone;
}

export function refStatus(cwd: string, ref: string): number | null {
	return spawnSync("git", ["rev-parse", "--verify", "--quiet", ref], { cwd })
		.status;
}

export function remoteRef(repos: Repos, ref: string): string | null {
	const result = spawnSync("git", ["rev-parse", "--verify", "--quiet", ref], {
		cwd: repos.origin,
		encoding: "utf8",
	});
	return result.status === 0 ? result.stdout.trim() : null;
}

export function remoteNote(repos: Repos, commit: string): ProofRecord {
	return parseProofRecord(
		git(repos.origin, "notes", `--ref=${PROOF_NOTES_REF}`, "show", commit)
	);
}

export function refsSnapshot(repo: string): string {
	return git(repo, "for-each-ref", "--format=%(refname) %(objectname)");
}

export function runShipCli(
	cwd: string,
	args: ReadonlyArray<string>
): SpawnSyncReturns<string> {
	return spawnSync(process.execPath, [SHIP_SCRIPT, ...args], {
		cwd,
		encoding: "utf8",
		timeout: 60_000,
	});
}

// git runs for real in the checkout; pnpm/node are recorded and succeed.
export function trunkIo(
	work: string,
	servedAtStart: string | null,
	readiness: ReadinessPayload = {}
) {
	const calls: Array<string> = [];
	const lines: Array<string> = [];
	const deployCommits: Array<string> = [];
	let served = servedAtStart;
	let clockMs = 0;
	const io: ReleaseIo & {
		calls: Array<string>;
		lines: Array<string>;
		deployCommits: Array<string>;
	} = {
		calls,
		lines,
		deployCommits,
		exec(command, args, options) {
			calls.push([command, ...args].join(" "));
			if (command !== "git") {
				const commit = options.env?.STACK_COMMIT;
				if (commit !== undefined) {
					deployCommits.push(commit);
					served = commit;
				}
				return { status: 0, stdout: "", stderr: "" };
			}
			const result = spawnSync("git", args, {
				cwd: work,
				encoding: "utf8",
				timeout: GIT_TIMEOUT_MS,
			});
			return {
				status: result.status ?? 1,
				stdout: result.stdout,
				stderr: result.stderr,
			};
		},
		async fetch(url) {
			calls.push(`fetch ${url}`);
			if (url.endsWith("/api/readiness")) {
				return Response.json(readiness);
			}
			return Response.json({ ok: true, commit: served, version: "v-1" });
		},
		async sleep(durationMs) {
			clockMs += durationMs;
		},
		nowMs: () => clockMs,
		log(line) {
			lines.push(line);
		},
	};
	return io;
}

export const pushed = (io: { calls: Array<string> }) =>
	io.calls.some((call) => call.startsWith("git push"));
