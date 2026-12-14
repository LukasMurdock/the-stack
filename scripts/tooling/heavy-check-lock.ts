import { execFileSync, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
	lstat,
	mkdtemp,
	readFile,
	rename,
	rm,
	rmdir,
	writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { z } from "zod";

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

const lockOwnerSchema = z.object({
	pid: z.number().int().positive(),
	token: z.string().min(1).optional(),
	command: z.string(),
	cwd: z.string(),
	startedAt: z.string(),
	processStartTime: z.string().min(1).optional(),
});
export type LockOwner = z.infer<typeof lockOwnerSchema>;

const lockGrantSchema = z.object({
	pid: z.number().int().positive(),
	token: z.string().min(1),
});

const nodeErrorSchema = z.object({
	code: z.string(),
});

interface LockLease {
	readonly token: string;
	readonly owner: LockOwner;
	readonly release: () => Promise<void>;
}

type PidStatus = "alive" | "dead" | "eperm";

interface LockRuntimeOptions {
	directory?: string;
	pollMs?: number;
	ownerlessGraceMs?: number;
	onWait?: (holder: LockOwner) => void;
	now?: () => number;
	signal?: AbortSignal;
	checkPid?: (pid: number) => PidStatus;
	getProcessStartTime?: (pid: number) => string | undefined;
	beforeReclaim?: (
		directory: string,
		observedIdentity: string
	) => Promise<void>;
}

function errorCode(error: Error): string | undefined {
	const parsed = nodeErrorSchema.safeParse(error);
	return parsed.success ? parsed.data.code : undefined;
}

function defaultCheckPid(pid: number): PidStatus {
	try {
		process.kill(pid, 0);
		return "alive";
	} catch (error) {
		const code = error instanceof Error ? errorCode(error) : undefined;
		if (code === "ESRCH") {
			return "dead";
		}
		if (code === "EPERM") {
			return "eperm";
		}
		return "alive";
	}
}

function readProcessStartTime(pid: number): string | undefined {
	try {
		// Normalize locale and timezone so processes running under different
		// LC_ALL/TZ settings compute identical start-time strings for the same PID.
		const output = execFileSync(
			"ps",
			["-o", "lstart=", "-p", String(pid)],
			{
				encoding: "utf8",
				stdio: ["ignore", "pipe", "ignore"],
				env: { ...process.env, LC_ALL: "C", TZ: "UTC" },
			}
		).trim();
		return output || undefined;
	} catch {
		return undefined;
	}
}

export function isOwnerAlive(
	holder: LockOwner,
	{
		checkPid = defaultCheckPid,
		getProcessStartTime = readProcessStartTime,
	}: Pick<LockRuntimeOptions, "checkPid" | "getProcessStartTime"> = {}
): boolean {
	const status = checkPid(holder.pid);
	if (status === "dead") {
		return false;
	}
	if (!holder.processStartTime) {
		return true;
	}
	const currentStart = getProcessStartTime(holder.pid);
	return !currentStart || currentStart === holder.processStartTime;
}

type OwnerReadResult =
	| { kind: "valid"; raw: string; owner: LockOwner }
	| { kind: "corrupt"; raw: string }
	| { kind: "missing" }
	| { kind: "unreadable" };

async function readOwnerRecord(directory: string): Promise<OwnerReadResult> {
	let raw: string;
	try {
		raw = await readFile(path.join(directory, "owner.json"), "utf8");
	} catch (error) {
		if (error instanceof Error && errorCode(error) === "ENOENT") {
			return { kind: "missing" };
		}
		return { kind: "unreadable" };
	}
	try {
		const parsed = lockOwnerSchema.safeParse(JSON.parse(raw));
		return parsed.success
			? { kind: "valid", raw, owner: parsed.data }
			: { kind: "corrupt", raw };
	} catch {
		return { kind: "corrupt", raw };
	}
}

async function lockGenerationKey(
	directory: string,
	payload: string
): Promise<string | null> {
	try {
		const stats = await lstat(directory);
		return `${stats.dev}:${stats.ino}:${Math.trunc(stats.mtimeMs)}:${payload}`;
	} catch (error) {
		if (error instanceof Error && errorCode(error) === "ENOENT") {
			return null;
		}
		throw error;
	}
}

/**
 * Generation-safe reclamation: renames the stale lock to a tombstone keyed by
 * the directory's inode/mtime and observed owner payload, kept nonempty on disk.
 * A second waiter that observed the same stale generation computes the exact
 * same tombstone path and fails with EEXIST/ENOTEMPTY instead of displacing a
 * newly acquired live replacement lock.
 */
export async function reclaimStaleLock(
	directory: string,
	observedIdentity: string
): Promise<boolean> {
	const identity = createHash("sha256")
		.update(observedIdentity)
		.digest("hex");
	const tombstone = `${directory}.stale-${identity}`;
	try {
		await rename(directory, tombstone);
		return true;
	} catch (error) {
		const code = error instanceof Error ? errorCode(error) : undefined;
		if (
			code &&
			["ENOENT", "EEXIST", "ENOTEMPTY", "EPERM", "EACCES"].includes(code)
		) {
			return false;
		}
		throw error;
	}
}

async function tryReclaimOwnerlessOrCorrupt(
	directory: string,
	record: Extract<
		OwnerReadResult,
		{ kind: "missing" | "corrupt" | "unreadable" }
	>,
	ownerlessGraceMs: number,
	now: () => number
): Promise<boolean> {
	let stats: Awaited<ReturnType<typeof lstat>>;
	try {
		stats = await lstat(directory);
	} catch (error) {
		if (error instanceof Error && errorCode(error) === "ENOENT") {
			return true;
		}
		throw error;
	}
	if (now() - stats.mtimeMs < ownerlessGraceMs) {
		return false;
	}
	if (record.kind === "missing" && stats.isDirectory()) {
		try {
			// POSIX rmdir atomically removes only an empty directory and fails with
			// ENOTEMPTY if a live populated lock (with owner.json) now occupies it.
			await rmdir(directory);
			return true;
		} catch (error) {
			const code = error instanceof Error ? errorCode(error) : undefined;
			if (
				code &&
				["ENOENT", "ENOTEMPTY", "EEXIST", "EPERM", "EACCES"].includes(
					code
				)
			) {
				return false;
			}
			throw error;
		}
	}
	const payload =
		record.kind === "corrupt" ? `corrupt:${record.raw}` : "unreadable";
	const generationKey = `${stats.dev}:${stats.ino}:${Math.trunc(stats.mtimeMs)}:${payload}`;
	return reclaimStaleLock(directory, generationKey);
}

async function tryPublishLock(
	directory: string,
	record: LockOwner
): Promise<boolean> {
	// Check lstat first so POSIX rename cannot silently overwrite an existing
	// empty owner-less directory before its grace period expires.
	try {
		await lstat(directory);
		return false;
	} catch (error) {
		if (!(error instanceof Error && errorCode(error) === "ENOENT")) {
			throw error;
		}
	}

	const pending = await mkdtemp(`${directory}.publishing-`);
	let published = false;
	try {
		await writeFile(
			path.join(pending, "owner.json"),
			JSON.stringify(record),
			{ flag: "wx" }
		);
		// Because every published lock directory is nonempty, rename cannot replace
		// an already-published lock held by another contender.
		await rename(pending, directory);
		published = true;
		return true;
	} catch (error) {
		const code = error instanceof Error ? errorCode(error) : undefined;
		if (code && ["EEXIST", "ENOTEMPTY", "EPERM", "EACCES"].includes(code)) {
			return false;
		}
		throw error;
	} finally {
		if (!published) {
			await rm(pending, { recursive: true, force: true });
		}
	}
}

async function releaseOwnedLock(
	directory: string,
	pid: number,
	token: string
): Promise<void> {
	const current = await readOwnerRecord(directory);
	if (
		current.kind !== "valid" ||
		current.owner.pid !== pid ||
		current.owner.token !== token
	) {
		return;
	}
	const retired = `${directory}.released-${token}`;
	try {
		await rename(directory, retired);
	} catch (error) {
		if (error instanceof Error && errorCode(error) === "ENOENT") {
			return;
		}
		throw error;
	}
	await rm(retired, { recursive: true, force: true });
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

		const record = await readOwnerRecord(directory);
		if (record.kind === "valid") {
			if (
				!isOwnerAlive(record.owner, { checkPid, getProcessStartTime })
			) {
				const generationKey = await lockGenerationKey(
					directory,
					record.raw
				);
				if (generationKey) {
					await beforeReclaim?.(directory, generationKey);
					if (await reclaimStaleLock(directory, generationKey)) {
						continue;
					}
				}
			} else if (now() - reported >= 60_000) {
				onWait(record.owner);
				reported = now();
			}
		} else if (
			await tryReclaimOwnerlessOrCorrupt(
				directory,
				record,
				ownerlessGraceMs,
				now
			)
		) {
			continue;
		}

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
