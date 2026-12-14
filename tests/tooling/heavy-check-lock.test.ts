import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { z } from "zod";
import {
	acquireHeavyCheckLock,
	acquireHeavyCheckLockLease,
	hasValidInheritedLock,
	heavyLockTokenEnvironment,
	isOwnerAlive,
	reclaimStaleLock,
	runLockedCommand,
} from "../../scripts/tooling/heavy-check-lock.ts";
import type { LockOwner } from "../../scripts/tooling/heavy-check-lock.ts";

const owner = (pid: number, extra: Partial<LockOwner> = {}): LockOwner => ({
	pid,
	command: `check ${pid}`,
	cwd: "/repo",
	startedAt: "2026-10-19T00:00:00Z",
	...extra,
});

async function lockDirectory() {
	return path.join(
		await mkdtemp(path.join(os.tmpdir(), "heavy-lock-test-")),
		"lock"
	);
}

test("heavy commands run one at a time", async () => {
	const directory = await lockDirectory();
	const events: Array<string> = [];
	const run = async (name: string) => {
		const release = await acquireHeavyCheckLock(owner(process.pid), {
			directory,
			pollMs: 5,
			onWait: () => undefined,
		});
		events.push(`${name} start`);
		await new Promise((resolve) => {
			setTimeout(resolve, 20);
		});
		events.push(`${name} end`);
		await release();
	};
	await Promise.all([run("a"), run("b"), run("c")]);
	for (let index = 0; index < events.length; index += 2) {
		assert.equal(events[index + 1], events[index]?.replace("start", "end"));
	}
});

test("a lock whose holder no longer runs is reclaimed without waiting", async () => {
	const directory = await lockDirectory();
	await mkdir(directory);
	// A pid far above any live process.
	await writeFile(
		path.join(directory, "owner.json"),
		JSON.stringify(owner(2 ** 30))
	);
	const waits: Array<LockOwner> = [];
	const release = await acquireHeavyCheckLock(owner(process.pid), {
		directory,
		pollMs: 5,
		onWait: (holder) => waits.push(holder),
	});
	assert.deepEqual(waits, []);
	assert.equal(
		JSON.parse(await readFile(path.join(directory, "owner.json"), "utf8"))
			.pid,
		process.pid
	);
	await release();
});

test("does not displace a live replacement lock when two waiters race to reclaim the same dead owner", async () => {
	const directory = await lockDirectory();
	await mkdir(directory);
	const deadRaw = JSON.stringify(
		owner(2 ** 30, { token: "dead-generation-token" })
	);
	await writeFile(path.join(directory, "owner.json"), deadRaw);

	let observedGenerationKey = "";
	let waiterBEnteredBeforeReclaim: (() => void) | undefined;
	const waiterBObservedStale = new Promise<void>((resolve) => {
		waiterBEnteredBeforeReclaim = resolve;
	});
	let allowWaiterBToReclaim: (() => void) | undefined;
	const releaseWaiterB = new Promise<void>((resolve) => {
		allowWaiterBToReclaim = resolve;
	});
	let waiterBObservedLive: (() => void) | undefined;
	const sawLiveOwner = new Promise<void>((resolve) => {
		waiterBObservedLive = resolve;
	});

	const waiterBPromise = acquireHeavyCheckLockLease(
		owner(process.pid, { command: "waiter-b" }),
		{
			directory,
			pollMs: 5,
			onWait: (holder) => {
				if (holder.command === "live-owner-c") {
					waiterBObservedLive?.();
				}
			},
			beforeReclaim: async (_dir, generationKey) => {
				observedGenerationKey = generationKey;
				assert.equal(generationKey.endsWith(`:${deadRaw}`), true);
				waiterBEnteredBeforeReclaim?.();
				await releaseWaiterB;
			},
		}
	);

	await waiterBObservedStale;

	assert.equal(
		await reclaimStaleLock(directory, observedGenerationKey),
		true
	);
	const liveLease = await acquireHeavyCheckLockLease(
		owner(process.pid, { command: "live-owner-c" }),
		{
			directory,
			pollMs: 5,
			onWait: () => undefined,
		}
	);

	allowWaiterBToReclaim?.();
	await sawLiveOwner;

	const currentOwner = JSON.parse(
		await readFile(path.join(directory, "owner.json"), "utf8")
	);
	assert.equal(currentOwner.pid, process.pid);
	assert.equal(currentOwner.token, liveLease.token);
	assert.equal(currentOwner.command, "live-owner-c");

	await liveLease.release();
	const waiterBLease = await waiterBPromise;
	assert.equal(waiterBLease.owner.command, "waiter-b");
	await waiterBLease.release();
});

test("preserves a fresh owner-less directory during its grace period and reclaims it afterward", async () => {
	const directory = await lockDirectory();
	await mkdir(directory);

	let acquiredBeforeGrace = false;
	let fakeNow = Date.now();
	let polls = 0;
	let polledTwice: (() => void) | undefined;
	const sawGraceHold = new Promise<void>((resolve) => {
		polledTwice = resolve;
	});
	const pending = acquireHeavyCheckLockLease(
		owner(process.pid, { command: "after-grace" }),
		{
			directory,
			pollMs: 5,
			ownerlessGraceMs: 5000,
			now: () => {
				polls++;
				if (polls >= 3) {
					polledTwice?.();
				}
				return fakeNow;
			},
			onWait: () => undefined,
		}
	).then((lease) => {
		acquiredBeforeGrace = true;
		return lease;
	});

	await sawGraceHold;
	assert.equal(acquiredBeforeGrace, false);

	fakeNow += 10_000;
	const lease = await pending;
	assert.equal(lease.owner.command, "after-grace");
	const onDisk = JSON.parse(
		await readFile(path.join(directory, "owner.json"), "utf8")
	);
	assert.equal(onDisk.token, lease.token);
	assert.equal(onDisk.command, "after-grace");
	await lease.release();
});

test("reclaims 0-byte or repeated corrupt owner.json files after the grace period without wedging", async () => {
	const directory = await lockDirectory();

	for (let occurrence = 1; occurrence <= 2; occurrence++) {
		await mkdir(directory);
		await writeFile(path.join(directory, "owner.json"), "");
		const past = new Date(Date.now() - 60_000 - occurrence * 1000);
		await utimes(directory, past, past);

		const lease = await acquireHeavyCheckLockLease(
			owner(process.pid, { command: `corrupt-recovery-${occurrence}` }),
			{
				directory,
				pollMs: 5,
				ownerlessGraceMs: 1000,
				onWait: () => undefined,
			}
		);
		assert.equal(lease.owner.command, `corrupt-recovery-${occurrence}`);
		await lease.release();
	}
});

test("reclaims a lock when the recorded PID is reused by a process with a different start time", async () => {
	const directory = await lockDirectory();
	await mkdir(directory);
	await writeFile(
		path.join(directory, "owner.json"),
		JSON.stringify(
			owner(process.pid, {
				token: "old-process-token",
				processStartTime: "Mon Jan  1 00:00:00 2024",
			})
		)
	);

	assert.equal(
		isOwnerAlive(
			owner(process.pid, {
				processStartTime: "Mon Jan  1 00:00:00 2024",
			}),
			{
				checkPid: () => "alive",
				getProcessStartTime: () => "Sun Dec 13 12:00:00 2026",
			}
		),
		false
	);

	const lease = await acquireHeavyCheckLockLease(
		owner(process.pid, {
			command: "after-pid-reuse",
			processStartTime: "Sun Dec 13 12:00:00 2026",
		}),
		{
			directory,
			pollMs: 5,
			checkPid: () => "alive",
			getProcessStartTime: () => "Sun Dec 13 12:00:00 2026",
			onWait: () => undefined,
		}
	);
	assert.equal(lease.owner.command, "after-pid-reuse");
	await lease.release();
});

test("validates inherited lock tokens against owner.json and rejects forged or stale tokens", async () => {
	const directory = await lockDirectory();
	const lease = await acquireHeavyCheckLockLease(owner(process.pid), {
		directory,
		pollMs: 5,
		onWait: () => undefined,
	});

	const validToken = JSON.stringify({
		pid: lease.owner.pid,
		token: lease.token,
	});
	assert.equal(await hasValidInheritedLock(validToken, { directory }), true);
	assert.equal(await hasValidInheritedLock("1", { directory }), false);
	assert.equal(
		await hasValidInheritedLock(
			JSON.stringify({ pid: lease.owner.pid, token: "forged" }),
			{ directory }
		),
		false
	);
	assert.equal(
		await hasValidInheritedLock(
			JSON.stringify({ pid: 2 ** 30, token: lease.token }),
			{ directory }
		),
		false
	);

	await lease.release();
	assert.equal(await hasValidInheritedLock(validToken, { directory }), false);
});

test("does not allow unverified env flags or forged tokens to bypass the lock", async () => {
	const directory = await lockDirectory();
	const lease = await acquireHeavyCheckLockLease(
		owner(process.pid, { command: "active" }),
		{
			directory,
			pollMs: 5,
			onWait: () => undefined,
		}
	);

	const blocked = runLockedCommand(
		[process.execPath, "-e", "process.exit(0)"],
		{
			directory,
			pollMs: 5,
			env: {
				...process.env,
				HEAVY_CHECK_LOCK: "off",
				HEAVY_CHECK_LOCK_HELD: "1",
				REWIRE_HEAVY_LOCK: "off",
				REWIRE_HEAVY_LOCK_HELD: "1",
				[heavyLockTokenEnvironment]: JSON.stringify({
					pid: process.pid,
					token: "forged",
				}),
			},
		}
	);

	let settled = false;
	void blocked.then(() => {
		settled = true;
	});
	// Wait for the holder to confirm the lock is still untouched after an event-loop turn.
	assert.equal(
		await hasValidInheritedLock(
			JSON.stringify({ pid: lease.owner.pid, token: lease.token }),
			{ directory }
		),
		true
	);
	assert.equal(settled, false);

	await lease.release();
	assert.equal(await blocked, 0);
});

test("aborts cleanly when signaled while waiting for an active lock", async () => {
	const directory = await lockDirectory();
	const lease = await acquireHeavyCheckLockLease(
		owner(process.pid, { command: "holder" }),
		{
			directory,
			pollMs: 5,
			onWait: () => undefined,
		}
	);
	try {
		const abortController = new AbortController();
		const waiting = acquireHeavyCheckLockLease(
			owner(process.pid, { command: "waiter" }),
			{
				directory,
				pollMs: 5,
				signal: abortController.signal,
				onWait: () => {
					abortController.abort();
				},
			}
		);
		await assert.rejects(waiting, /Lock acquisition aborted/);
		const onDisk = JSON.parse(
			await readFile(path.join(directory, "owner.json"), "utf8")
		);
		assert.equal(onDisk.token, lease.token);
		assert.equal(onDisk.command, "holder");
	} finally {
		await lease.release();
	}
});

test("a waiting command says who holds the lock", async () => {
	const directory = await lockDirectory();
	const release = await acquireHeavyCheckLock(owner(process.pid), {
		directory,
	});
	const waits: Array<LockOwner> = [];
	let reported: (() => void) | undefined;
	const sawWait = new Promise<void>((resolve) => {
		reported = resolve;
	});
	const second = acquireHeavyCheckLock(owner(process.pid), {
		directory,
		pollMs: 5,
		onWait: (holder) => {
			waits.push(holder);
			reported?.();
		},
	});
	await sawWait;
	assert.equal(waits[0]?.command, `check ${process.pid}`);
	await release();
	await (
		await second
	)();
});

// A command that type-checks, builds, or runs the behavior or browser suites.
// Lint, formatting and single-file scripts are light enough to run freely.
const heavyRunner =
	/\btsc\b|\bastro build\b|playwright test|--test "tests\/(?:unit|integration)/u;
const lock = "scripts/tooling/heavy-check-lock.ts";
// `preview` builds and then serves until stopped; holding the lock that long
// would stall every other checkout.
const exempt = new Set(["preview"]);

test("package scripts run every heavy command under the machine-wide lock", () => {
	const { scripts } = z
		.object({ scripts: z.record(z.string(), z.string()) })
		.parse(
			JSON.parse(
				readFileSync(
					path.join(import.meta.dirname, "../../package.json"),
					"utf8"
				)
			)
		);
	// An :unlocked script is fine when every caller takes the lock.
	const callers = (name: string) =>
		Object.values(scripts).filter((command) =>
			new RegExp(`pnpm (?:run )?${name}(?:\\s|$)`).test(command)
		);
	const unlocked = Object.entries(scripts)
		.filter(
			([name, command]) =>
				!exempt.has(name) &&
				heavyRunner.test(command) &&
				!command.includes(lock)
		)
		.filter(
			([name]) =>
				!name.endsWith(":unlocked") ||
				callers(name).length === 0 ||
				callers(name).some((command) => !command.includes(lock))
		)
		.map(([name]) => name);
	assert.deepEqual(unlocked, []);
});
