import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import {
	defaultCheckPid,
	errorCode,
	isOwnerAlive,
	lockGenerationKey,
	readOwnerRecord,
	readProcessStartTime,
	reclaimStaleLock,
	releaseOwnedLock,
	tryPublishLock,
	tryReclaimOwnerlessOrCorrupt,
} from "./heavy-check-lock-state.ts";
import type {
	LockOwner,
	LockRuntimeOptions,
} from "./heavy-check-lock-state.ts";

export { isOwnerAlive, reclaimStaleLock } from "./heavy-check-lock-state.ts";
export type { LockOwner } from "./heavy-check-lock-state.ts";

// Type checks, builds and test runs each take gigabytes. Several checkouts or
// agents running them at once exhausted the machine's memory, so heavy commands
// take one machine-wide lock and run one at a time. Ported from the-stack
// (scripts/node/tooling/heavy-check-lock.ts) and sharing its lock directory and
// token protocol, so crit and the-stack commands on the same machine wait safely
// for each other. Child commands started by a live lock holder inherit it only
// by presenting a token verified against owner.json.
//
// Usage: node scripts/tooling/heavy-check-lock.ts <command> [args...]

export const heavyLockTokenEnvironment = "STACK_HEAVY_LOCK_TOKEN";
const defaultLockDirectory = path.join(os.tmpdir(), "stack-heavy-check.lock");
const defaultOwnerlessGraceMs = 10_000;
const defaultKillGraceMs = 5000;

const lockGrantSchema = z.object({
	pid: z.number().int().positive(),
	token: z.string().min(1),
});

interface LockLease {
	readonly token: string;
	readonly owner: LockOwner;
	readonly release: () => Promise<void>;
}

/**
 * Verifies an inherited lock token against the live owner.json on disk.
 * A forged or stale environment token is rejected so it cannot bypass the lock.
 */
export async function hasValidInheritedLock(
	tokenValue: string | undefined,
	{
		directory = defaultLockDirectory,
		checkPid = defaultCheckPid,
		getProcessStartTime = readProcessStartTime,
	}: Pick<
		LockRuntimeOptions,
		"directory" | "checkPid" | "getProcessStartTime"
	> = {}
): Promise<boolean> {
	if (!tokenValue) {
		return false;
	}
	let parsedJson: unknown;
	try {
		parsedJson = JSON.parse(tokenValue);
	} catch {
		return false;
	}
	const grant = lockGrantSchema.safeParse(parsedJson);
	if (!grant.success) {
		return false;
	}
	const current = await readOwnerRecord(directory);
	if (current.kind !== "valid") {
		return false;
	}
	if (
		current.owner.pid !== grant.data.pid ||
		current.owner.token !== grant.data.token
	) {
		return false;
	}
	return isOwnerAlive(current.owner, { checkPid, getProcessStartTime });
}

async function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
	if (signal?.aborted) {
		throw new Error("Lock acquisition aborted.");
	}
	await new Promise<void>((resolve, reject) => {
		const timer = setTimeout(() => {
			signal?.removeEventListener("abort", onAbort);
			resolve();
		}, ms);
		const onAbort = () => {
			clearTimeout(timer);
			reject(new Error("Lock acquisition aborted."));
		};
		signal?.addEventListener("abort", onAbort, { once: true });
	});
}

type ContentionResult =
	| { readonly kind: "reclaimed" }
	| { readonly kind: "waiting"; readonly reported: number };

async function handleLockContention(
	directory: string,
	reported: number,
	options: {
		readonly ownerlessGraceMs: number;
		readonly onWait: (holder: LockOwner) => void;
		readonly now: () => number;
		readonly checkPid: NonNullable<LockRuntimeOptions["checkPid"]>;
		readonly getProcessStartTime: NonNullable<
			LockRuntimeOptions["getProcessStartTime"]
		>;
		readonly beforeReclaim: LockRuntimeOptions["beforeReclaim"];
	}
): Promise<ContentionResult> {
	const record = await readOwnerRecord(directory);
	if (record.kind !== "valid") {
		const reclaimed = await tryReclaimOwnerlessOrCorrupt(
			directory,
			record,
			options.ownerlessGraceMs,
			options.now
		);
		return reclaimed
			? { kind: "reclaimed" }
			: { kind: "waiting", reported };
	}
	if (
		!isOwnerAlive(record.owner, {
			checkPid: options.checkPid,
			getProcessStartTime: options.getProcessStartTime,
		})
	) {
		const generationKey = await lockGenerationKey(directory, record.raw);
		if (generationKey) {
			await options.beforeReclaim?.(directory, generationKey);
			if (await reclaimStaleLock(directory, generationKey)) {
				return { kind: "reclaimed" };
			}
		}
		return { kind: "waiting", reported };
	}
	if (options.now() - reported >= 60_000) {
		options.onWait(record.owner);
		return { kind: "waiting", reported: options.now() };
	}
	return { kind: "waiting", reported };
}

/**
 * Takes the machine-wide lock once it is free, atomically publishing owner.json
 * and using generation-safe tombstone reclamation for dead holders.
 */
export async function acquireHeavyCheckLockLease(
	owner: LockOwner,
	{
		directory = defaultLockDirectory,
		pollMs = 2000,
		ownerlessGraceMs = defaultOwnerlessGraceMs,
		onWait = (holder: LockOwner) =>
			console.error(
				`Waiting for another heavy check to finish: ${holder.command} (pid ${holder.pid}, ${holder.cwd}, since ${holder.startedAt}).`
			),
		now = () => Date.now(),
		signal,
		checkPid = defaultCheckPid,
		getProcessStartTime = readProcessStartTime,
		beforeReclaim,
	}: LockRuntimeOptions = {}
): Promise<LockLease> {
	let reported = 0;
	const ownerStartTime =
		owner.processStartTime?.trim() || getProcessStartTime(owner.pid);
	const stableToken = owner.token?.trim() || randomUUID();

	for (;;) {
		if (signal?.aborted) {
			throw new Error("Lock acquisition aborted.");
		}
		const publishedOwner: LockOwner = {
			...owner,
			token: stableToken,
			startedAt: new Date(now()).toISOString(),
		};
		if (ownerStartTime) {
			publishedOwner.processStartTime = ownerStartTime;
		}
		if (await tryPublishLock(directory, publishedOwner)) {
			let released = false;
			return {
				token: stableToken,
				owner: publishedOwner,
				release: async () => {
					if (released) {
						return;
					}
					released = true;
					await releaseOwnedLock(
						directory,
						publishedOwner.pid,
						stableToken
					);
				},
			};
		}

		const contention = await handleLockContention(directory, reported, {
			ownerlessGraceMs,
			onWait,
			now,
			checkPid,
			getProcessStartTime,
			beforeReclaim,
		});
		if (contention.kind === "reclaimed") {
			continue;
		}
		reported = contention.reported;

		await sleepWithAbort(pollMs, signal);
	}
}

export async function acquireHeavyCheckLock(
	owner: LockOwner,
	options: LockRuntimeOptions = {}
): Promise<() => Promise<void>> {
	const lease = await acquireHeavyCheckLockLease(owner, options);
	return lease.release;
}

function signalProcessGroup(
	pid: number | undefined,
	signal: NodeJS.Signals
): void {
	if (!pid) {
		return;
	}
	if (process.platform !== "win32") {
		try {
			process.kill(-pid, signal);
			return;
		} catch {
			// Fall back to signaling the direct child if group signaling fails.
		}
	}
	try {
		process.kill(pid, signal);
	} catch {
		// Child already exited.
	}
}

async function waitForProcessGroupExit(
	pid: number | undefined,
	timeoutMs: number
): Promise<void> {
	if (!pid || process.platform === "win32") {
		return;
	}
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		try {
			process.kill(-pid, 0);
		} catch (error) {
			if (error instanceof Error && errorCode(error) === "ESRCH") {
				return;
			}
			return;
		}
		await new Promise((resolve) => {
			setTimeout(resolve, 25);
		});
	}
	signalProcessGroup(pid, "SIGKILL");
}

function signalExitCode(signal: NodeJS.Signals): number {
	if (signal === "SIGHUP") {
		return 129;
	}
	if (signal === "SIGINT") {
		return 130;
	}
	if (signal === "SIGTERM") {
		return 143;
	}
	return 1;
}

export async function runLockedCommand(
	argv: ReadonlyArray<string>,
	{
		directory = defaultLockDirectory,
		env = process.env,
		pollMs = 2000,
		ownerlessGraceMs = defaultOwnerlessGraceMs,
		killGraceMs = defaultKillGraceMs,
	}: Pick<LockRuntimeOptions, "directory" | "pollMs" | "ownerlessGraceMs"> & {
		env?: NodeJS.ProcessEnv;
		killGraceMs?: number;
	} = {}
): Promise<number> {
	const [command, ...args] = argv;
	if (!command) {
		console.error(
			"Usage: node scripts/tooling/heavy-check-lock.ts <command> [args...]"
		);
		return 2;
	}

	const abortController = new AbortController();
	let receivedSignal: NodeJS.Signals | null = null;
	let activeChildPid: number | undefined;
	let escalationTimer: ReturnType<typeof setTimeout> | null = null;

	const signals: ReadonlyArray<NodeJS.Signals> = [
		"SIGINT",
		"SIGTERM",
		"SIGHUP",
	];
	const onSignal = (signal: NodeJS.Signals) => {
		receivedSignal ??= signal;
		abortController.abort();
		if (activeChildPid) {
			signalProcessGroup(activeChildPid, signal);
			escalationTimer ??= setTimeout(() => {
				signalProcessGroup(activeChildPid, "SIGKILL");
			}, killGraceMs);
		}
	};
	for (const signal of signals) {
		process.on(signal, onSignal);
	}

	let lease: LockLease | null = null;
	try {
		const inherited = await hasValidInheritedLock(
			env[heavyLockTokenEnvironment],
			{ directory }
		);
		if (!inherited) {
			lease = await acquireHeavyCheckLockLease(
				{
					pid: process.pid,
					command: [command, ...args].join(" "),
					cwd: process.cwd(),
					startedAt: new Date().toISOString(),
				},
				{
					directory,
					pollMs,
					ownerlessGraceMs,
					signal: abortController.signal,
				}
			);
		}

		if (receivedSignal) {
			return signalExitCode(receivedSignal);
		}

		const childEnv: NodeJS.ProcessEnv = { ...env };
		if (lease) {
			childEnv[heavyLockTokenEnvironment] = JSON.stringify({
				pid: lease.owner.pid,
				token: lease.token,
			});
		}

		const child = spawn(command, args, {
			stdio: "inherit",
			detached: process.platform !== "win32",
			env: childEnv,
		});
		activeChildPid = child.pid;

		const childCode = await new Promise<number>((resolve) => {
			child.on("error", (error) => {
				console.error(error.message);
				resolve(1);
			});
			child.on("exit", (exitCode, signal) =>
				resolve(exitCode ?? (signal ? 1 : 0))
			);
		});

		if (receivedSignal) {
			await waitForProcessGroupExit(activeChildPid, killGraceMs);
			return signalExitCode(receivedSignal);
		}
		return childCode;
	} catch {
		return receivedSignal ? signalExitCode(receivedSignal) : 1;
	} finally {
		if (escalationTimer) {
			clearTimeout(escalationTimer);
		}
		for (const signal of signals) {
			process.off(signal, onSignal);
		}
		await lease?.release();
	}
}

if (
	process.argv[1] &&
	import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
	process.exitCode = await runLockedCommand(process.argv.slice(2));
}
