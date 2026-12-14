import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import type { SpawnSyncReturns } from "node:child_process";
import {
	chmodSync,
	cpSync,
	existsSync,
	symlinkSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after, before, describe } from "node:test";
import { z } from "zod";
import { appName } from "../../config/cloudflare.mjs";

// `just` is not installed by `pnpm install`, so every documented command and
// CI step must be a package.json script; the justfile only aliases them.

const root = process.cwd();
const COMMAND_TIMEOUT_MS = 120_000;

const scripts = new Set(
	Object.keys(
		z
			.object({ scripts: z.record(z.string(), z.string()) })
			.parse(JSON.parse(readFileSync("package.json", "utf8"))).scripts
	)
);
// pnpm's own commands, which docs may use without a script of that name.
const pnpmCommands = new Set(["install", "exec", "dlx", "add", "run"]);

function markdownFiles(directory: string): Array<string> {
	return readdirSync(directory, { recursive: true, encoding: "utf8" })
		.filter((name) => name.endsWith(".md"))
		.map((name) => path.join(directory, name));
}

const documented = [
	".github/workflows/ci.yml",
	"justfile",
	"AGENTS.md",
	"README.md",
	"CONTRIBUTING.md",
	...markdownFiles("docs"),
	...markdownFiles("src/content/docs"),
];

function createTempDir(prefix: string, cleanups: Array<() => void>): string {
	const directory = mkdtempSync(path.join(tmpdir(), prefix));
	cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
	return directory;
}

function runNode(
	args: ReadonlyArray<string>,
	env: Readonly<Record<string, string>> = {}
) {
	return spawnSync(process.execPath, args, {
		cwd: root,
		encoding: "utf8",
		env: { ...process.env, ...env },
		timeout: COMMAND_TIMEOUT_MS,
	});
}

test("every `pnpm <name>` in CI, the justfile and docs names a script", () => {
	const missing: Array<string> = [];
	let commandCount = 0;
	for (const file of documented) {
		const text = readFileSync(file, "utf8");
		for (const match of text.matchAll(
			// Commands, not prose: code lines, inline code, CI steps, chains.
			/(?:^\s*|`|run: |&& )pnpm (?:-s )?(?:run )?([a-z][\w:-]*)/gm
		)) {
			const name = match[1];
			if (name === undefined) {
				continue;
			}
			commandCount++;
			if (!scripts.has(name) && !pnpmCommands.has(name)) {
				missing.push(`${file}: pnpm ${name}`);
			}
		}
	}
	assert.ok(commandCount > 20, `only ${commandCount} commands matched`);
	assert.deepEqual(missing, []);
});

test("CI never needs just, and each just recipe only calls pnpm", () => {
	const ci = readFileSync(".github/workflows/ci.yml", "utf8");
	assert.doesNotMatch(ci, /\bjust\b/);
	const recipeLines = readFileSync("justfile", "utf8")
		.split("\n")
		.filter((line) => line.startsWith("    "))
		.map((line) => line.trim());
	assert.ok(recipeLines.length > 0);
	const other = recipeLines.filter(
		(line) => !line.startsWith("pnpm ") && line !== "@just --list"
	);
	assert.deepEqual(other, []);
});

// A copy of the checkout's files (including uncommitted edits) sharing its
// node_modules, so a command can rewrite generated files without touching the
// working tree that concurrent tests, tsc and lint read.
function isolatedCheckout(cleanups: Array<() => void>) {
	const copy = createTempDir("stack-checkout-", cleanups);
	const listed = spawnSync(
		"git",
		["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
		{ cwd: root, encoding: "utf8", timeout: COMMAND_TIMEOUT_MS }
	);
	assert.equal(listed.status, 0, listed.stderr);
	for (const file of listed.stdout.split("\0")) {
		// Deleted-but-tracked files are listed too; skip them.
		if (file === "" || !existsSync(path.join(root, file))) {
			continue;
		}
		// Tracked symlinks (e.g. .agents/skills) are copied as links.
		cpSync(path.join(root, file), path.join(copy, file), {
			recursive: true,
			verbatimSymlinks: true,
		});
	}
	symlinkSync(
		path.join(root, "node_modules"),
		path.join(copy, "node_modules")
	);
	return copy;
}

describe("script CLI commands", () => {
	const cleanups: Array<() => void> = [];
	const tree = "src/react-app/routeTree.gen.ts";
	let expectedTree = "";
	let regeneratedTree = "";
	let freshD1: SpawnSyncReturns<string> | undefined;
	let emptyD1: SpawnSyncReturns<string> | undefined;
	let usageD1: SpawnSyncReturns<string> | undefined;
	let forwardedLogs: SpawnSyncReturns<string> | undefined;
	let missingLogs: SpawnSyncReturns<string> | undefined;
	let routesResult: SpawnSyncReturns<string> | undefined;
	let newRouteResult: SpawnSyncReturns<string> | undefined;
	let newRouteFile = "";
	let newRouteUsage: SpawnSyncReturns<string> | undefined;

	before(() => {
		const d1Dir = createTempDir("stack-find-d1-", cleanups);
		freshD1 = runNode([
			"scripts/find-d1-sqlite.mjs",
			"core_users",
			path.join(d1Dir, "missing"),
		]);
		emptyD1 = runNode(["scripts/find-d1-sqlite.mjs", "core_users", d1Dir]);
		usageD1 = runNode(["scripts/find-d1-sqlite.mjs"]);

		const bin = createTempDir("stack-logs-bin-", cleanups);
		const fake = path.join(bin, "wrangler");
		writeFileSync(
			fake,
			`#!${process.execPath}\nprocess.stdout.write(JSON.stringify(process.argv.slice(2)));\nprocess.exitCode = 3;\n`
		);
		chmodSync(fake, 0o755);
		const PATH = `${bin}${path.delimiter}${process.env.PATH ?? ""}`;
		forwardedLogs = runNode(["scripts/logs.ts", "--format", "json"], {
			PATH,
		});
		const empty = createTempDir("stack-logs-empty-", cleanups);
		missingLogs = runNode(["scripts/logs.ts"], { PATH: empty });

		expectedTree = readFileSync(tree, "utf8");
		const copy = isolatedCheckout(cleanups);
		writeFileSync(path.join(copy, tree), "// stale\n");
		routesResult = spawnSync("pnpm", ["routes"], {
			cwd: copy,
			encoding: "utf8",
			timeout: COMMAND_TIMEOUT_MS,
		});
		regeneratedTree = readFileSync(path.join(copy, tree), "utf8");

		const newRouteDir = createTempDir("stack-new-route-", cleanups);
		mkdirSync(path.join(newRouteDir, "src/react-app/routes"), {
			recursive: true,
		});
		newRouteResult = spawnSync(
			process.execPath,
			[path.join(root, "scripts/new-route.mjs"), "_public/reports"],
			{ cwd: newRouteDir, encoding: "utf8", timeout: COMMAND_TIMEOUT_MS }
		);
		const scaffolded = path.join(
			newRouteDir,
			"src/react-app/routes/_public/reports.tsx"
		);
		newRouteFile = existsSync(scaffolded)
			? readFileSync(scaffolded, "utf8")
			: "";
		newRouteUsage = spawnSync(
			process.execPath,
			[path.join(root, "scripts/new-route.mjs")],
			{ cwd: newRouteDir, encoding: "utf8", timeout: COMMAND_TIMEOUT_MS }
		);
	});

	after(() => {
		for (const cleanup of cleanups) {
			cleanup();
		}
	});

	test("find-d1-sqlite points a fresh checkout at local setup", () => {
		assert.ok(freshD1 && emptyD1 && usageD1);
		assert.equal(freshD1.status, 1);
		assert.match(freshD1.stderr, /No local D1 state at .*missing/);
		assert.match(freshD1.stderr, /pnpm local:setup/);
		// State exists but lacks the table: migrations, not setup, are missing.
		assert.equal(emptyD1.status, 1);
		assert.match(emptyD1.stderr, /pnpm db:local:migrate/);
		assert.equal(usageD1.status, 1);
		assert.match(usageD1.stderr, /Usage:/);
	});

	test("pnpm logs tails the configured app name and forwards arguments", () => {
		assert.ok(forwardedLogs && missingLogs);
		assert.equal(forwardedLogs.status, 3, forwardedLogs.stderr);
		assert.deepEqual(JSON.parse(forwardedLogs.stdout), [
			"tail",
			appName,
			"--format",
			"json",
		]);
		assert.equal(missingLogs.status, 1);
		assert.match(missingLogs.stderr, /wrangler was not found.*pnpm logs/);
	});

	test("pnpm routes regenerates a stale route tree", () => {
		assert.ok(routesResult);
		assert.equal(
			routesResult.status,
			0,
			`${routesResult.stdout}\n${routesResult.stderr}`
		);
		assert.equal(regeneratedTree, expectedTree);
	});

	test("routes:new scaffolds a route and names the regeneration command", () => {
		assert.ok(newRouteResult && newRouteUsage);
		assert.equal(newRouteResult.status, 0, newRouteResult.stderr);
		assert.match(newRouteResult.stdout, /pnpm routes/);
		assert.match(newRouteFile, /createFileRoute\("\/_public\/reports"\)/);
		assert.equal(newRouteUsage.status, 1);
		assert.match(newRouteUsage.stderr, /Usage: pnpm routes:new/);
	});
});
