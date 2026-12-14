import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import type { SpawnSyncReturns } from "node:child_process";
import {
	copyFileSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	rmSync,
	symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after, before, describe } from "node:test";
import { z } from "zod";
import {
	EXAMPLE_PATHS,
	MARKED_FILES,
	markerKind,
	parseExampleRemoveOptions,
	removeMarkedBlocks,
} from "../../scripts/example-remove.ts";
import { UsageError } from "../../scripts/lib/cli.ts";

const root = process.cwd();
const script = path.join(root, "scripts", "example-remove.ts");
const COMMAND_TIMEOUT_MS = 5 * 60_000;
// Generated in place by tools; a copy must not share the real checkout's.
const LOCAL_NODE_MODULES_ENTRIES = new Set([
	".astro",
	".cache",
	".tmp",
	".vite",
]);
// Anything that would still name the example once it is gone.
const EXAMPLE_REFERENCE =
	/features\/projects|project\.create|first-feature|ProjectsPage|example-projects|example:remove|createProject|Create project|organizationId\/projects|projectsRoutes|from "\.\/projects"/;

function run(
	command: string,
	args: ReadonlyArray<string>,
	cwd: string
): SpawnSyncReturns<string> {
	return spawnSync(command, [...args], {
		cwd,
		encoding: "utf8",
		timeout: COMMAND_TIMEOUT_MS,
	});
}

function repositoryFiles(directory: string): Array<string> {
	const listed = run(
		"git",
		["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
		directory
	);
	assert.equal(listed.status, 0, listed.stderr);
	return listed.stdout
		.split("\0")
		.filter(
			(file) => file !== "" && existsSync(path.join(directory, file))
		);
}

// The copy has no .git: walk it, skipping generated and linked folders.
const COPY_SKIPPED_DIRECTORIES = new Set([".astro", "node_modules"]);
const COPY_FILES_MAX = 5000;
function copyFiles(copy: string): Array<string> {
	const files: Array<string> = [];
	const pending = [""];
	for (
		let directory = pending.pop();
		directory !== undefined;
		directory = pending.pop()
	) {
		for (const entry of readdirSync(path.join(copy, directory), {
			withFileTypes: true,
		})) {
			const relative = path.join(directory, entry.name);
			if (entry.isDirectory()) {
				if (!COPY_SKIPPED_DIRECTORIES.has(entry.name)) {
					pending.push(relative);
				}
			} else {
				files.push(relative);
			}
		}
		assert.ok(files.length <= COPY_FILES_MAX, "copy has too many files");
	}
	return files;
}

function textFiles(directory: string, files: ReadonlyArray<string>) {
	return files.flatMap((file) => {
		if (/\.(png|jpe?g|gif|webp|ico|woff2?)$/.test(file)) {
			return [];
		}
		const fullPath = path.join(directory, file);
		if (!lstatSync(fullPath).isFile()) {
			return [];
		}
		return [{ file, text: readFileSync(fullPath, "utf8") }];
	});
}

// Tracked and new files plus a node_modules of links to the real packages,
// so tools run in the copy without writing to this checkout.
function copyRepository(cleanups: Array<() => void>): string {
	const copy = mkdtempSync(path.join(tmpdir(), "stack-example-remove-"));
	cleanups.push(() => rmSync(copy, { recursive: true, force: true }));
	for (const file of repositoryFiles(root)) {
		const source = path.join(root, file);
		mkdirSync(path.dirname(path.join(copy, file)), { recursive: true });
		if (lstatSync(source).isSymbolicLink()) {
			symlinkSync(readlinkSync(source), path.join(copy, file));
		} else {
			copyFileSync(source, path.join(copy, file));
		}
	}
	mkdirSync(path.join(copy, "node_modules"));
	for (const entry of readdirSync(path.join(root, "node_modules"))) {
		if (LOCAL_NODE_MODULES_ENTRIES.has(entry)) {
			continue;
		}
		symlinkSync(
			path.join(root, "node_modules", entry),
			path.join(copy, "node_modules", entry)
		);
	}
	return copy;
}

function assertSucceeded(result: ReturnType<typeof run>, label: string) {
	assert.equal(
		result.status,
		0,
		`${label}\n${result.stdout.slice(-4000)}\n${result.stderr.slice(-4000)}`
	);
}

test("example:remove options: defaults, flags and malformed input", () => {
	assert.deepEqual(parseExampleRemoveOptions([]), {
		kind: "run",
		options: { dryRun: false, deployed: false },
	});
	assert.deepEqual(parseExampleRemoveOptions(["--dry-run", "--deployed"]), {
		kind: "run",
		options: { dryRun: true, deployed: true },
	});
	assert.deepEqual(parseExampleRemoveOptions(["-h"]), { kind: "help" });
	for (const argv of [["--force"], ["projects"], ["--dry-run=yes"]]) {
		assert.throws(() => parseExampleRemoveOptions(argv), UsageError);
	}
});

test("marked blocks are removed whole and malformed markers stop the removal", () => {
	assert.equal(markerKind("\t// example:start"), "start");
	assert.equal(markerKind("{/* example:end */}"), "end");
	assert.equal(markerKind("<!-- example:start -->"), "start");
	assert.equal(markerKind("Wrap it in `example:start` comments."), undefined);
	assert.equal(markerKind("// example:started"), undefined);
	const edit = removeMarkedBlocks(
		"file.ts",
		"a\n// example:start\nb\n// example:end\nc\n<!-- example:start -->\nd\n<!-- example:end -->\n"
	);
	assert.deepEqual(edit, {
		file: "file.ts",
		content: "a\nc\n",
		blockCount: 2,
		removedLineCount: 6,
	});
	for (const [content, message] of [
		["// example:start\n// example:start\n", /inside the block/],
		["// example:end\n", /without example:start/],
		["a\n// example:start\nb\n", /never closed/],
	] as const) {
		assert.throws(() => removeMarkedBlocks("file.ts", content), message);
	}
});

describe("example:remove end-to-end", () => {
	const cleanups: Array<() => void> = [];
	let repoFiles: Array<string> = [];
	let dryRunResult: SpawnSyncReturns<string> | undefined;
	let rejectedResult: SpawnSyncReturns<string> | undefined;
	let removedCopy = "";
	let removeResult: SpawnSyncReturns<string> | undefined;
	let formatResult: SpawnSyncReturns<string> | undefined;
	let buildTypesResult: SpawnSyncReturns<string> | undefined;
	let testTypesResult: SpawnSyncReturns<string> | undefined;
	let deployedCopy = "";
	let deployedResult: SpawnSyncReturns<string> | undefined;

	before(() => {
		repoFiles = repositoryFiles(root);
		dryRunResult = run(process.execPath, [script, "--dry-run"], root);
		rejectedResult = run(process.execPath, [script, "--keep"], root);

		removedCopy = copyRepository(cleanups);
		removeResult = run(
			process.execPath,
			["scripts/example-remove.ts"],
			removedCopy
		);
		formatResult = run(
			"pnpm",
			["exec", "oxfmt", "--check", "."],
			removedCopy
		);
		buildTypesResult = run("pnpm", ["exec", "tsc", "-b"], removedCopy);
		testTypesResult = run(
			"pnpm",
			["exec", "tsc", "-p", "tsconfig.tests.json"],
			removedCopy
		);

		deployedCopy = copyRepository(cleanups);
		deployedResult = run(
			process.execPath,
			["scripts/example-remove.ts", "--deployed"],
			deployedCopy
		);
	});

	after(() => {
		for (const cleanup of cleanups) {
			cleanup();
		}
	});

	test("only the manifest's shared files carry example markers", () => {
		const marked = textFiles(root, repoFiles)
			.flatMap(({ file, text }) =>
				text.split("\n").some((line) => markerKind(line) !== undefined)
					? [file]
					: []
			)
			.sort();
		assert.deepEqual(marked, [...MARKED_FILES].sort());
	});

	test("example:remove --dry-run lists the manifest and changes nothing", () => {
		assert.ok(dryRunResult && rejectedResult);
		assertSucceeded(dryRunResult, "dry run");
		for (const file of [...EXAMPLE_PATHS, ...MARKED_FILES]) {
			assert.ok(
				dryRunResult.stdout.includes(file),
				`dry run omits ${file}`
			);
			assert.ok(
				existsSync(path.join(root, file)),
				`dry run removed ${file}`
			);
		}
		assert.match(
			dryRunResult.stdout,
			/delete {2}src\/bindings\/d1\/core\/drizzle\/0003_example-projects\.sql/
		);
		assert.match(dryRunResult.stdout, /Dry run: nothing changed\./);
		assert.equal(rejectedResult.status, 2, rejectedResult.stderr);
		assert.match(rejectedResult.stderr, /Unknown option '--keep'/);
		assert.match(rejectedResult.stderr, /Usage:/);
	});

	test("example:remove leaves a copy that formats and type-checks without the example", () => {
		assert.ok(
			removeResult && formatResult && buildTypesResult && testTypesResult
		);
		assertSucceeded(removeResult, "example:remove");
		// JSON edits drop one entry and keep everything else, key order included.
		const packageText = readFileSync(
			path.join(root, "package.json"),
			"utf8"
		);
		assert.equal(
			readFileSync(path.join(removedCopy, "package.json"), "utf8"),
			packageText.replace(/^\t\t"example:remove": .*\n/m, "")
		);
		const journalPath = "src/bindings/d1/core/drizzle/meta/_journal.json";
		const readJson = (directory: string) =>
			z
				.record(z.string(), z.unknown())
				.parse(
					JSON.parse(
						readFileSync(path.join(directory, journalPath), "utf8")
					)
				);
		const beforeJournal = readJson(root);
		const entries = z.array(z.unknown()).parse(beforeJournal.entries);
		assert.equal(
			JSON.stringify(readJson(removedCopy)),
			JSON.stringify({ ...beforeJournal, entries: entries.slice(0, -1) })
		);
		for (const file of EXAMPLE_PATHS) {
			assert.ok(
				!existsSync(path.join(removedCopy, file)),
				`${file} remains`
			);
		}
		const migrations = path.join(
			removedCopy,
			"src/bindings/d1/core/drizzle"
		);
		assert.ok(
			!existsSync(path.join(migrations, "0003_example-projects.sql"))
		);
		const leftovers = textFiles(
			removedCopy,
			copyFiles(removedCopy)
		).flatMap(({ file, text }) =>
			text
				.split("\n")
				.flatMap((line, index) =>
					EXAMPLE_REFERENCE.test(line) ||
					markerKind(line) !== undefined
						? [`${file}:${index + 1}: ${line.trim()}`]
						: []
				)
		);
		assert.deepEqual(leftovers, []);
		assertSucceeded(formatResult, "format");
		assertSucceeded(buildTypesResult, "tsc -b");
		assertSucceeded(testTypesResult, "test types");
	});

	test("example:remove --deployed keeps the migration history and drops the table", () => {
		assert.ok(deployedResult);
		assertSucceeded(deployedResult, "example:remove --deployed");
		const migrations = path.join(
			deployedCopy,
			"src/bindings/d1/core/drizzle"
		);
		assert.ok(
			existsSync(path.join(migrations, "0003_example-projects.sql"))
		);
		const drop = readdirSync(migrations).filter((file) =>
			file.startsWith("0004_")
		);
		assert.deepEqual(drop, ["0004_drop-example-projects.sql"]);
		assert.match(
			readFileSync(path.join(migrations, drop[0]), "utf8"),
			/DROP TABLE `projects`/
		);
	});
});
