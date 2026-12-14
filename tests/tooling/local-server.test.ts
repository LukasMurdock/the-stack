import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import type { ChildProcess, SpawnSyncReturns } from "node:child_process";
import { once } from "node:events";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after, before, describe } from "node:test";
import { z } from "zod";
import { isAlive, stopProcessTree } from "../../scripts/lib/local-server.ts";
import {
	buildFingerprint,
	claimE2EPort,
	releaseE2EPort,
	stampMatches,
} from "../../scripts/testing/e2e.ts";

const devServer = path.resolve("scripts/dev-server.ts");
const tcpAddressSchema = z.object({ port: z.number() });

function createTempDir(prefix: string, cleanups: Array<() => void>): string {
	const directory = mkdtempSync(path.join(tmpdir(), prefix));
	cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
	return directory;
}

async function listen(server: Server): Promise<number> {
	await new Promise<void>((resolve) => {
		server.listen(0, resolve);
	});
	return tcpAddressSchema.parse(server.address()).port;
}

function closeServer(server: Server): Promise<void> {
	return new Promise<void>((resolve) => {
		server.close(() => {
			resolve();
		});
	});
}

function waitUntilDead(
	pids: ReadonlyArray<number>,
	timeoutMs = 2000
): Promise<void> {
	if (pids.every((pid) => !isAlive(pid))) {
		return Promise.resolve();
	}
	return new Promise<void>((resolve) => {
		const deadline = Date.now() + timeoutMs;
		const timer = setInterval(() => {
			if (pids.every((pid) => !isAlive(pid)) || Date.now() >= deadline) {
				clearInterval(timer);
				resolve();
			}
		}, 10);
	});
}

// A parent with a child and grandchild, standing in for astro dev -> workerd.
// Resolves the root child process and all three PIDs once all are running.
async function processTree(
	cleanups: Array<() => void>,
	{ leafIgnoresTerm = false, detached = false } = {}
): Promise<{ root: ChildProcess; pids: Array<number> }> {
	const leaf = `${leafIgnoresTerm ? 'process.on("SIGTERM", () => {});' : ""} console.log(process.pid); setInterval(() => {}, 1000);`;
	const middle = `const c = require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(leaf)}], { stdio: ["ignore", "inherit", "inherit"] }); console.log(process.pid); setInterval(() => {}, 1000);`;
	const root = spawn(
		process.execPath,
		[
			"-e",
			`require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(middle)}], { stdio: ["ignore", "inherit", "inherit"] }); setInterval(() => {}, 1000);`,
		],
		{ stdio: ["ignore", "pipe", "inherit"], detached }
	);
	const pids: Array<number> = [root.pid ?? 0];
	cleanups.push(() => {
		for (const pid of pids) {
			if (isAlive(pid)) {
				process.kill(pid, "SIGKILL");
			}
		}
	});
	const childPids = await new Promise<Array<number>>((resolve, reject) => {
		let output = "";
		const onData = (chunk: Buffer) => {
			output += chunk.toString();
			const lines = output.trim().split("\n").filter(Boolean);
			if (lines.length >= 2) {
				root.stdout.off("data", onData);
				resolve(lines.map(Number));
			}
		};
		root.stdout.on("data", onData);
		root.once("error", reject);
	});
	pids.push(...childPids);
	return { root, pids };
}

function stopRecorded(cleanups: Array<() => void>, pid: number) {
	const root = createTempDir("stack-dev-stop-", cleanups);
	mkdirSync(path.join(root, ".astro"));
	const lock = path.join(root, ".astro", "dev.json");
	writeFileSync(lock, JSON.stringify({ pid, url: "http://localhost:4321/" }));
	const result = spawnSync(process.execPath, [devServer, "stop"], {
		cwd: root,
		encoding: "utf8",
	});
	return { result, lock };
}

async function spawnExitedPid(): Promise<number> {
	const exited = spawn(process.execPath, ["-e", ""]);
	await once(exited, "exit");
	assert.ok(exited.pid !== undefined);
	return exited.pid;
}

describe("dev:stop process tree handling", () => {
	const cleanups: Array<() => void> = [];
	let treePids: Array<number> = [];
	let treeStop:
		| { result: SpawnSyncReturns<string>; lock: string }
		| undefined;
	let treeAliveAfter: Array<number> = [];

	let orphanPids: Array<number> = [];
	let orphanStop:
		| { result: SpawnSyncReturns<string>; lock: string }
		| undefined;
	let orphansAliveAfter: Array<number> = [];

	let escalatePids: Array<number> = [];
	let escalateResult:
		| { stopped: Array<number>; killed: Array<number> }
		| undefined;

	before(async () => {
		const tree = await processTree(cleanups);
		treePids = tree.pids;
		treeStop = stopRecorded(cleanups, treePids[0] ?? 0);
		await waitUntilDead(treePids);
		treeAliveAfter = treePids.filter((pid) => isAlive(pid));

		const detachedTree = await processTree(cleanups, { detached: true });
		const [leader = 0, ...orphans] = detachedTree.pids;
		orphanPids = orphans;
		const leaderExited = once(detachedTree.root, "exit");
		process.kill(leader, "SIGKILL");
		await leaderExited;
		orphanStop = stopRecorded(cleanups, leader);
		await waitUntilDead(orphanPids);
		orphansAliveAfter = orphanPids.filter((pid) => isAlive(pid));

		const termTree = await processTree(cleanups, { leafIgnoresTerm: true });
		escalatePids = termTree.pids;
		escalateResult = await stopProcessTree(escalatePids[0] ?? 0, 300);
	});

	after(() => {
		for (const cleanup of cleanups) {
			cleanup();
		}
	});

	test("dev:stop stops the recorded server's whole process tree", () => {
		assert.ok(treeStop);
		assert.equal(treeStop.result.status, 0, treeStop.result.stderr);
		assert.throws(() => readFileSync(treeStop?.lock ?? ""));
		assert.match(treeStop.result.stdout, /pid \d+, 3 processes\)/);
		assert.deepEqual(treeAliveAfter, []);
	});

	// Astro escalates to SIGKILL, which orphans workerd; the background server's
	// process group still identifies it.
	test("dev:stop reaps the process group of a crashed background server", () => {
		assert.ok(orphanStop);
		assert.equal(orphanStop.result.status, 0, orphanStop.result.stderr);
		assert.throws(() => readFileSync(orphanStop?.lock ?? ""));
		assert.match(orphanStop.result.stdout, /2 processes\)/);
		assert.deepEqual(orphansAliveAfter, []);
	});

	test("stopProcessTree escalates to SIGKILL after the grace period", () => {
		assert.ok(escalateResult);
		assert.deepEqual(
			escalateResult.stopped.toSorted((a, b) => a - b),
			escalatePids.toSorted((a, b) => a - b)
		);
		assert.deepEqual(escalateResult.killed, [escalatePids[2]]);
	});
});

describe("dev:start and dev:wait lifecycle", () => {
	const cleanups: Array<() => void> = [];
	let liveResult: SpawnSyncReturns<string> | undefined;
	let staleResult: SpawnSyncReturns<string> | undefined;
	let stalePort = 0;
	let staleLock = "";
	let healthyWaitStatus: number | null = null;
	let discoveredWaitStatus: number | null = null;
	let timedOutWait: { status: number | null; seconds: number } | undefined;

	before(async () => {
		const startRoot = createTempDir("stack-dev-start-", cleanups);
		mkdirSync(path.join(startRoot, ".astro"));
		staleLock = path.join(startRoot, ".astro", "dev.json");
		writeFileSync(
			staleLock,
			JSON.stringify({ pid: process.pid, url: "http://localhost:4999/" })
		);
		liveResult = spawnSync(process.execPath, [devServer, "start"], {
			cwd: startRoot,
			encoding: "utf8",
		});

		const busy = createServer();
		cleanups.push(() => busy.close());
		stalePort = await listen(busy);
		const deadPid = await spawnExitedPid();
		writeFileSync(
			staleLock,
			JSON.stringify({ pid: deadPid, url: "http://localhost:4999/" })
		);
		staleResult = spawnSync(
			process.execPath,
			[devServer, "start", "--port", String(stalePort)],
			{ cwd: startRoot, encoding: "utf8" }
		);

		const healthy = createServer((request, response) => {
			response.statusCode = request.url === "/api/health" ? 200 : 404;
			response.end();
		});
		// Accepts connections but never answers, like a wedged dev server.
		const hung = createServer(() => {});
		cleanups.push(() => {
			healthy.close();
			hung.closeAllConnections();
			hung.close();
		});
		const healthyPort = await listen(healthy);
		const hungPort = await listen(hung);

		const runWait = async (
			port: number,
			cwd = createTempDir("stack-dev-wait-", cleanups)
		) => {
			const started = Date.now();
			const child = spawn(
				process.execPath,
				[devServer, "wait", "--timeout", "3"],
				{
					cwd,
					env: {
						...process.env,
						APP_URL: `http://localhost:${port}`,
					},
				}
			);
			const [status] = await once(child, "exit");
			return {
				status: z.number().nullable().parse(status),
				seconds: (Date.now() - started) / 1000,
			};
		};

		healthyWaitStatus = (await runWait(healthyPort)).status;

		// A foreground server records itself only after it starts listening.
		// Write the lock as soon as dev:wait performs its first health probe.
		const discoverCwd = createTempDir("stack-dev-wait-", cleanups);
		let recorded = false;
		const fallback = createServer((_request, response) => {
			if (!recorded) {
				recorded = true;
				mkdirSync(path.join(discoverCwd, ".astro"), {
					recursive: true,
				});
				writeFileSync(
					path.join(discoverCwd, ".astro", "dev.json"),
					JSON.stringify({
						pid: process.pid,
						url: `http://localhost:${healthyPort}/`,
					})
				);
			}
			response.statusCode = 503;
			response.end();
		});
		cleanups.push(() => fallback.close());
		const fallbackPort = await listen(fallback);
		discoveredWaitStatus = (await runWait(fallbackPort, discoverCwd))
			.status;

		timedOutWait = await runWait(hungPort);
	});

	after(() => {
		for (const cleanup of cleanups) {
			cleanup();
		}
	});

	test("pnpm dev refuses a live server, clears a stale lock and fails fast on a busy port", () => {
		assert.ok(liveResult && staleResult);
		assert.equal(liveResult.status, 1);
		assert.match(
			liveResult.stderr,
			new RegExp(
				`already running at http://localhost:4999 \\(pid ${process.pid}\\)`
			)
		);
		assert.equal(staleResult.status, 1);
		assert.match(staleResult.stdout, /Removed stale dev server lock/);
		assert.match(
			staleResult.stderr,
			new RegExp(`Port ${stalePort} is already in use`)
		);
		assert.throws(() => readFileSync(staleLock));
	});

	test("dev:wait bounds each health request and the overall deadline", () => {
		assert.ok(timedOutWait);
		assert.equal(healthyWaitStatus, 0);
		assert.equal(discoveredWaitStatus, 0);
		assert.equal(timedOutWait.status, 1);
		assert.ok(timedOutWait.seconds < 10, `waited ${timedOutWait.seconds}s`);
	});
});

describe("E2E port registry and build fingerprint", () => {
	const cleanups: Array<() => void> = [];
	let deadPid = 0;
	let beforeInit: string | null = null;
	let initial: string | null = null;
	let withSalt: string | null = null;
	let afterNonBuildEdits: string | null = null;
	let edited: string | null = null;
	let added: string | null = null;
	let removed: string | null = null;
	let stampPath = "";

	before(async () => {
		deadPid = await spawnExitedPid();

		const root = createTempDir("stack-e2e-fingerprint-", cleanups);
		beforeInit = buildFingerprint(root);
		const git = (...args: Array<string>) =>
			execFileSync("git", args, { cwd: root, stdio: "ignore" });
		git("init", "-q");
		mkdirSync(path.join(root, "src"));
		mkdirSync(path.join(root, "tests"));
		writeFileSync(path.join(root, ".gitignore"), "ignored.txt\n");
		writeFileSync(path.join(root, "src", "page.ts"), "one");
		writeFileSync(path.join(root, "tests", "page.test.ts"), "one");
		git("add", ".");
		initial = buildFingerprint(root);
		withSalt = buildFingerprint(root, "port 5000");

		writeFileSync(path.join(root, "tests", "page.test.ts"), "two");
		writeFileSync(path.join(root, "README.md"), "docs");
		writeFileSync(path.join(root, "ignored.txt"), "local");
		afterNonBuildEdits = buildFingerprint(root);

		writeFileSync(path.join(root, "src", "page.ts"), "two");
		edited = buildFingerprint(root);
		writeFileSync(path.join(root, "src", "new.ts"), "untracked");
		added = buildFingerprint(root);
		rmSync(path.join(root, "src", "page.ts"));
		removed = buildFingerprint(root);

		stampPath = path.join(root, "stamp.json");
		writeFileSync(stampPath, JSON.stringify({ fingerprint: initial }));
	});

	after(() => {
		for (const cleanup of cleanups) {
			cleanup();
		}
	});

	test("browser runs claim distinct ports and reject a busy explicit port", async (t) => {
		const registry = mkdtempSync(path.join(tmpdir(), "stack-e2e-ports-"));
		t.after(() => rmSync(registry, { recursive: true, force: true }));
		const busy = createServer();
		t.after(() => busy.close());
		const taken = await listen(busy);
		await assert.rejects(
			claimE2EPort(String(taken), { registry }),
			new RegExp(`STACK_E2E_PORT=${taken} is already in use`)
		);

		// A free port claimed by another live run is skipped; a dead run's claim
		// is reclaimed.
		const probe = createServer();
		const first = await listen(probe);
		await closeServer(probe);
		writeFileSync(
			path.join(registry, `${first}.pid`),
			String(process.ppid)
		);
		const second = await claimE2EPort(undefined, { registry, first });
		assert.notEqual(second, first);
		await assert.rejects(
			claimE2EPort(String(first), { registry }),
			/in use by another browser test run/
		);
		writeFileSync(path.join(registry, `${first}.pid`), String(deadPid));
		assert.equal(await claimE2EPort(String(first), { registry }), first);
		releaseE2EPort(first, registry);
		assert.throws(() => readFileSync(path.join(registry, `${first}.pid`)));
	});

	test("the E2E build fingerprint tracks build inputs, not tests", () => {
		assert.equal(beforeInit, null);
		assert.match(initial ?? "", /^[0-9a-f]{64}$/);
		assert.notEqual(withSalt, initial);
		assert.equal(afterNonBuildEdits, initial);
		assert.notEqual(edited, initial);
		assert.notEqual(added, edited);
		assert.notEqual(removed, added);

		const reuse = { rebuild: false };
		assert.equal(stampMatches(stampPath, initial, reuse), true);
		assert.equal(stampMatches(stampPath, edited, reuse), false);
		assert.equal(stampMatches(stampPath, null, reuse), false);
		assert.equal(
			stampMatches(stampPath, initial, { rebuild: true }),
			false
		);
	});
});
