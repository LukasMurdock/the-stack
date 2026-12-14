import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	lstat,
	mkdtemp,
	readFile,
	rename,
	rm,
	rmdir,
	writeFile,
} from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { z } from "zod";

export const lockOwnerSchema = z.object({
	pid: z.number().int().positive(),
	token: z.string().min(1).optional(),
	command: z.string(),
	cwd: z.string(),
	startedAt: z.string(),
	processStartTime: z.string().min(1).optional(),
});
export type LockOwner = z.infer<typeof lockOwnerSchema>;

const nodeErrorSchema = z.object({
	code: z.string(),
});

export type PidStatus = "alive" | "dead" | "eperm";

export interface LockRuntimeOptions {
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

export function errorCode(error: Error): string | undefined {
	const parsed = nodeErrorSchema.safeParse(error);
	return parsed.success ? parsed.data.code : undefined;
}

export function defaultCheckPid(pid: number): PidStatus {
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

export function readProcessStartTime(pid: number): string | undefined {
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

export type OwnerReadResult =
	| { kind: "valid"; raw: string; owner: LockOwner }
	| { kind: "corrupt"; raw: string }
	| { kind: "missing" }
	| { kind: "unreadable" };

export async function readOwnerRecord(
	directory: string
): Promise<OwnerReadResult> {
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

export async function lockGenerationKey(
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

export async function tryReclaimOwnerlessOrCorrupt(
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

export async function tryPublishLock(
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

export async function releaseOwnedLock(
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
