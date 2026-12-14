import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import test, { before } from "node:test";

const root = path.resolve(import.meta.dirname, "../..");
const subcommands = ["check", "test", "lint", "build"] as const;
const generatedFiles = [
	"src/tokens/generated/tokens.css",
	"src/tokens/generated/tokens.ts",
] as const;

const results = new Map<
	(typeof subcommands)[number],
	{ status: number | null; stdout: string; stderr: string }
>();
const beforeBuild = new Map<string, string>();
const afterBuild = new Map<string, string>();

before(() => {
	for (const file of generatedFiles) {
		beforeBuild.set(file, readFileSync(path.join(root, file), "utf8"));
	}
	for (const subcommand of subcommands) {
		const result = spawnSync("pnpm", ["exec", "kento", subcommand], {
			cwd: root,
			encoding: "utf8",
		});
		results.set(subcommand, {
			status: result.status,
			stdout: result.stdout,
			stderr: result.stderr,
		});
	}
	for (const file of generatedFiles) {
		afterBuild.set(file, readFileSync(path.join(root, file), "utf8"));
	}
});

test("kento validates, contrast-tests, lints, and matches committed generated tokens", () => {
	for (const subcommand of subcommands) {
		const result = results.get(subcommand);
		assert.ok(result, `Missing kento ${subcommand} result`);
		assert.equal(
			result.status,
			0,
			`kento ${subcommand} failed:\n${result.stdout}\n${result.stderr}`
		);
	}
	for (const file of generatedFiles) {
		assert.equal(
			beforeBuild.get(file),
			afterBuild.get(file),
			`${file} is out of date; run \`pnpm run tokens:build\` and commit the result.`
		);
	}
});
