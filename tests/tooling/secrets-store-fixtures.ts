import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { TestContext } from "node:test";
import { SECRETS_STORE_ID_UNPROVISIONED } from "../../config/cloudflare.mjs";
import type { WranglerResult } from "../../scripts/lib/flagship.ts";

export const STORE_ID = "a".repeat(32);
export const OTHER_STORE_ID = "b".repeat(32);

export function tempDir(t: TestContext, prefix: string): string {
	const directory = mkdtempSync(path.join(tmpdir(), prefix));
	t.after(() => rmSync(directory, { recursive: true, force: true }));
	return directory;
}

function tableLine(cells: ReadonlyArray<string>): string {
	return `│ ${cells.join(" │ ")} │`;
}

// Wrangler's cli-table3 rendering, as `secrets-store ... list` prints it.
export function table(
	rows: ReadonlyArray<Readonly<Record<string, string>>>
): string {
	const [first] = rows;
	if (first === undefined) {
		return "";
	}
	const header = Object.keys(first);
	return [
		" ⛅️ wrangler 4.151.0",
		"🔐 Listing...",
		`┌${"─".repeat(10)}┐`,
		tableLine(header),
		...rows.flatMap((row) => [
			`├${"─".repeat(10)}┤`,
			tableLine(header.map((key) => row[key] ?? "")),
		]),
		`└${"─".repeat(10)}┘`,
	].join("\n");
}

export const ok = (stdout: string): WranglerResult => ({
	status: 0,
	stdout,
	stderr: "",
});

export const fail = (stderr: string): WranglerResult => ({
	status: 1,
	stdout: "",
	stderr,
});

export const productionLike = {
	name: "fixture-stack",
	compatibility_date: "2025-10-08",
	secrets_store_secrets: [
		{
			binding: "BETTER_AUTH_SECRET",
			store_id: SECRETS_STORE_ID_UNPROVISIONED,
			secret_name: "FIXTURE_STACK_BETTER_AUTH_SECRET",
		},
	],
};

export function captureThrownError(fn: () => void): Error {
	try {
		fn();
	} catch (error) {
		assert.ok(error instanceof Error);
		return error;
	}
	assert.fail("Expected function to throw an Error");
}
