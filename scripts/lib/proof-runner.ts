import { execFileSync, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import {
	closeSync,
	mkdirSync,
	mkdtempSync,
	openSync,
	readSync,
	rmSync,
	statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { CommandError } from "./cli.ts";
import { stopProcessTree } from "./local-server.ts";
import {
	formatChanges,
	PROOF_GIT_TIMEOUT_MS,
	PROOF_LOG_TAIL_BYTES_MAX,
	resolveTarget,
	WORKING_TREE_STATUS_ARGS,
	workingTreeChanges,
} from "./proof.ts";
import type {
	ProofStep,
	ProofStepName,
	ProofSteps,
	ProofTarget,
} from "./proof.ts";

// A cold install on a slow network or loaded machine.
export const PROOF_INSTALL_TIMEOUT_MS = 15 * 60_000;
// Lint, build, type checks and every non-browser suite.
export const PROOF_VERIFY_TIMEOUT_MS = 45 * 60_000;
// A cold deploy build plus Void's re-bundle.
export const PROOF_DEPLOY_TIMEOUT_MS = 30 * 60_000;
// A cold production build plus the browser suite.
export const PROOF_E2E_TIMEOUT_MS = 45 * 60_000;
export const PROOF_LOG_DIRECTORY = ".proof";

export function git(cwd: string, args: ReadonlyArray<string>): string {
	return execFileSync("git", args, {
		cwd,
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
		timeout: PROOF_GIT_TIMEOUT_MS,
	}).trim();
}

export function repositoryRoot(): string {
	try {
		return git(process.cwd(), ["rev-parse", "--show-toplevel"]);
	} catch (error: unknown) {
		throw new CommandError("pnpm proof must run inside a git checkout.", {
			cause: error,
		});
	}
}

function assertClean(root: string): void {
	const changes = workingTreeChanges(git(root, WORKING_TREE_STATUS_ARGS));
	if (changes.length === 0) {
		return;
	}
	throw new CommandError(
		`The working tree has uncommitted or untracked changes, so a proof of HEAD would not\n` +
			`describe it. Commit or stash them, then rerun pnpm proof:\n${formatChanges(changes)}`
	);
}

type StepPlan = {
	readonly name: ProofStepName;
	readonly command: readonly [string, ...Array<string>];
	readonly timeoutMs: number;
};

const STEP_PLANS: readonly [StepPlan, StepPlan, StepPlan, StepPlan] = [
	{
		name: "install",
		command: ["pnpm", "install", "--frozen-lockfile"],
		timeoutMs: PROOF_INSTALL_TIMEOUT_MS,
	},
	{
		name: "verify",
		command: ["pnpm", "verify"],
		timeoutMs: PROOF_VERIFY_TIMEOUT_MS,
	},
	{
		name: "deploy",
		command: ["pnpm", "check:deploy"],
		timeoutMs: PROOF_DEPLOY_TIMEOUT_MS,
	},
	{
		name: "e2e",
		command: ["pnpm", "test:e2e"],
		timeoutMs: PROOF_E2E_TIMEOUT_MS,
	},
];

class Interrupted extends Error {
	constructor() {
		super("interrupted");
		this.name = "Interrupted";
	}
}

type StepContext = {
	readonly root: string;
	readonly copy: string;
	readonly logDirectory: string;
	readonly env: NodeJS.ProcessEnv;
	readonly signal: AbortSignal;
};

function readTail(file: string): string {
	const sizeBytes = statSync(file).size;
	const lengthBytes = Math.min(sizeBytes, PROOF_LOG_TAIL_BYTES_MAX);
	const buffer = Buffer.alloc(lengthBytes);
	const fd = openSync(file, "r");
	try {
		readSync(fd, buffer, 0, lengthBytes, sizeBytes - lengthBytes);
	} finally {
		closeSync(fd);
	}
	// A cut through a multi-byte character decodes to U+FFFD (3 bytes); trim
	// to stay within the bound.
	let tail = buffer.toString("utf8");
	while (Buffer.byteLength(tail) > PROOF_LOG_TAIL_BYTES_MAX) {
		tail = tail.slice(1);
	}
	return tail;
}

type Exit =
	| { readonly kind: "exited"; readonly exitCode: number | null }
	| { readonly kind: "timed_out" };

type StopReason =
	| { readonly kind: "timed_out" }
	| { readonly kind: "interrupted" };

// Runs one step in its own process group; on timeout or interrupt the whole
// tree (pnpm, its scripts, servers they started) is stopped.
async function spawnStep(
	plan: StepPlan,
	context: StepContext,
	logFd: number
): Promise<Exit> {
	if (context.signal.aborted) {
		throw new Interrupted();
	}
	const [command, ...args] = plan.command;
	const child: ChildProcess = spawn(command, args, {
		cwd: context.copy,
		env: context.env,
		stdio: ["ignore", logFd, logFd],
		detached: true,
	});
	let timer: NodeJS.Timeout | undefined;
	let onAbort: (() => void) | undefined;
	const exited = new Promise<Exit>((resolve, reject) => {
		child.once("error", reject);
		child.once("exit", (code) =>
			resolve({ kind: "exited", exitCode: code })
		);
	});
	const stopped = new Promise<StopReason>((resolve) => {
		timer = setTimeout(
			() => resolve({ kind: "timed_out" }),
			plan.timeoutMs
		);
		onAbort = () => resolve({ kind: "interrupted" });
		context.signal.addEventListener("abort", onAbort, { once: true });
	});
	try {
		const first = await Promise.race([exited, stopped]);
		if (first.kind === "exited") {
			return first;
		}
		if (child.pid !== undefined) {
			await stopProcessTree(child.pid);
		}
		if (first.kind === "interrupted") {
			throw new Interrupted();
		}
		return { kind: "timed_out" };
	} finally {
		clearTimeout(timer);
		if (onAbort !== undefined) {
			context.signal.removeEventListener("abort", onAbort);
		}
	}
}

async function runStep(
	plan: StepPlan,
	context: StepContext
): Promise<ProofStep> {
	const logFile = path.join(context.logDirectory, `${plan.name}.log`);
	const logFd = openSync(logFile, "w");
	const relativeLog = path.relative(context.root, logFile);
	process.stdout.write(
		`-> ${plan.name}: ${plan.command.join(" ")} (log: ${relativeLog})\n`
	);
	const startedMs = performance.now();
	let exit: Exit;
	try {
		exit = await spawnStep(plan, context, logFd);
	} finally {
		closeSync(logFd);
	}
	const durationMs = Math.round(performance.now() - startedMs);
	const base = {
		command: plan.command,
		durationMs,
		logPath: relativeLog,
		logTail: readTail(logFile),
	};
	if (exit.kind === "timed_out") {
		return {
			name: plan.name,
			...base,
			status: "timed_out",
			exitCode: null,
		};
	}
	const status = exit.exitCode === 0 ? "passed" : "failed";
	return { name: plan.name, ...base, status, exitCode: exit.exitCode };
}

function unranStep(plan: StepPlan, status: "skipped" | "not_run"): ProofStep {
	return {
		name: plan.name,
		command: plan.command,
		status,
		exitCode: null,
		durationMs: 0,
		logPath: null,
		logTail: "",
	};
}

// A step runs only if the one before it (null: none) passed.
async function runAfter(
	previous: ProofStep | null,
	plan: StepPlan,
	context: StepContext
): Promise<ProofStep> {
	if (previous !== null && previous.status !== "passed") {
		return unranStep(plan, "not_run");
	}
	const step = await runStep(plan, context);
	process.stdout.write(
		`   ${step.name} ${step.status} in ${(step.durationMs / 1000).toFixed(1)} s\n`
	);
	return step;
}

async function runSteps(
	context: StepContext,
	skipE2e: boolean
): Promise<ProofSteps> {
	const [installPlan, verifyPlan, deployPlan, e2ePlan] = STEP_PLANS;
	const install = await runAfter(null, installPlan, context);
	const verify = await runAfter(install, verifyPlan, context);
	const deploy = await runAfter(verify, deployPlan, context);
	const e2e =
		skipE2e && deploy.status === "passed"
			? unranStep(e2ePlan, "skipped")
			: await runAfter(deploy, e2ePlan, context);
	return [install, verify, deploy, e2e];
}

function createCopy(root: string, commit: string): string {
	const copy = mkdtempSync(path.join(tmpdir(), "proof-"));
	try {
		git(root, ["worktree", "add", "--detach", copy, commit]);
	} catch (error: unknown) {
		rmSync(copy, { recursive: true, force: true });
		throw error;
	}
	return copy;
}

// Synchronous so the signal path can use it too.
function removeCopy(root: string, copy: string): void {
	try {
		git(root, ["worktree", "remove", "--force", copy]);
	} catch (error: unknown) {
		// Already half-removed: delete the directory and drop the stale entry.
		process.stderr.write(
			`git worktree remove failed (${String(error)}); deleting ${copy}.\n`
		);
		rmSync(copy, { recursive: true, force: true });
		git(root, ["worktree", "prune"]);
	}
}

// The developer's node_modules/.bin (prepended by `pnpm proof`) must not
// shadow the copy's own binaries.
function stepEnv(root: string): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = { ...process.env };
	const inRepo = (entry: string) =>
		entry === root || entry.startsWith(`${root}${path.sep}`);
	env.PATH = (env.PATH ?? "")
		.split(path.delimiter)
		.filter((entry) => !inRepo(entry))
		.join(path.delimiter);
	// Each run claims its own e2e port.
	delete env.STACK_E2E_OWNER;
	return env;
}

export function pnpmVersion(root: string): string {
	try {
		return execFileSync("pnpm", ["--version"], {
			cwd: root,
			encoding: "utf8",
			stdio: ["ignore", "pipe", "pipe"],
			timeout: PROOF_GIT_TIMEOUT_MS,
		}).trim();
	} catch (error: unknown) {
		throw new CommandError(`pnpm --version failed: ${String(error)}`, {
			cause: error,
		});
	}
}

export type RunPrepared = {
	readonly root: string;
	readonly target: ProofTarget;
	readonly logDirectory: string;
};

export function prepareRun(): RunPrepared {
	const root = repositoryRoot();
	assertClean(root);
	const target = resolveTarget("HEAD", root);
	const logDirectory = path.join(root, PROOF_LOG_DIRECTORY, target.commit);
	rmSync(logDirectory, { recursive: true, force: true });
	mkdirSync(logDirectory, { recursive: true });
	return { root, target, logDirectory };
}

// Runs the steps in a fresh copy of the commit and always removes it (unless
// --keep), including on failure, SIGINT and SIGTERM. null: interrupted.
export async function runInCopy(
	run: RunPrepared,
	skipE2e: boolean,
	keep: boolean
): Promise<ProofSteps | null> {
	const copy = createCopy(run.root, run.target.commit);
	process.stdout.write(`Proving ${run.target.commit} in ${copy}\n`);
	const controller = new AbortController();
	const interrupt = (signal: NodeJS.Signals) => {
		process.stderr.write(
			`\n${signal}: stopping the current step and removing ${copy}.\n`
		);
		process.exitCode = signal === "SIGINT" ? 130 : 143;
		controller.abort();
	};
	process.on("SIGINT", interrupt);
	process.on("SIGTERM", interrupt);
	const env = stepEnv(run.root);
	const context = { ...run, copy, env, signal: controller.signal };
	try {
		return await runSteps(context, skipE2e);
	} catch (error: unknown) {
		if (error instanceof Error && error.name === "Interrupted") {
			return null;
		}
		throw error;
	} finally {
		process.off("SIGINT", interrupt);
		process.off("SIGTERM", interrupt);
		if (keep) {
			process.stdout.write(
				`Kept the checkout at ${copy}\nRemove it with: git worktree remove --force ${copy}\n`
			);
		} else {
			removeCopy(run.root, copy);
		}
	}
}
