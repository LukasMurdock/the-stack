import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path, { join } from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { unstable_getVarsForDev } from "wrangler";
import { localConfigPath } from "../../scripts/local-cloudflare.mjs";

const script = fileURLToPath(
	new URL("../../scripts/setup-local-env.mjs", import.meta.url)
);
const generator = fileURLToPath(
	new URL("../../scripts/local-cloudflare.mjs", import.meta.url)
);

describe("local configuration initializes missing secrets without rotating them or changing other settings", () => {
	const settings = '# Keep my settings\nADMIN_EMAIL="builder@example.test"\n';
	const results: Array<{
		initial: string | undefined;
		firstStatus: number | null;
		firstStderr: string;
		output: string;
		saved: string;
		secondStatus: number | null;
		secondStderr: string;
		savedAfterRerun: string;
	}> = [];
	const directories: Array<string> = [];

	before(() => {
		for (const initial of [
			undefined,
			"",
			'BETTER_AUTH_SECRET="replace-me"\n',
			'BETTER_AUTH_SECRET=""\n',
			'BETTER_AUTH_SECRET="\n"\n',
			"export BETTER_AUTH_SECRET = replace-me # keep inline comment\n",
			'BETTER_AUTH_SECRET="shadowed-value"\nBETTER_AUTH_SECRET="replace-me"\n',
		]) {
			const directory = mkdtempSync(join(tmpdir(), "stack-local-env-"));
			directories.push(directory);
			writeFileSync(
				join(directory, "local.env.example"),
				settings + 'BETTER_AUTH_SECRET="replace-me"\n'
			);
			const filename = join(directory, ".env");
			if (initial !== undefined) {
				writeFileSync(filename, settings + initial);
			}
			const runEnv = {
				...process.env,
				BETTER_AUTH_SECRET: "shell-must-not-hide-placeholder",
			};
			const first = spawnSync(process.execPath, [script], {
				cwd: directory,
				env: runEnv,
				encoding: "utf8",
			});
			const saved = readFileSync(filename, "utf8");
			const second = spawnSync(process.execPath, [script], {
				cwd: directory,
				env: runEnv,
				encoding: "utf8",
			});
			results.push({
				initial,
				firstStatus: first.status,
				firstStderr: first.stderr,
				output: first.stdout,
				saved,
				secondStatus: second.status,
				secondStderr: second.stderr,
				savedAfterRerun: readFileSync(filename, "utf8"),
			});
		}
	});

	after(() => {
		for (const directory of directories) {
			rmSync(directory, { recursive: true, force: true });
		}
	});

	test("preserves settings, generates a valid secret once, and keeps it across reruns", () => {
		for (const entry of results) {
			assert.equal(entry.firstStatus, 0, entry.firstStderr);
			assert.equal(entry.secondStatus, 0, entry.secondStderr);
			assert.ok(entry.saved.startsWith(settings));
			if (entry.initial?.includes("# keep inline comment")) {
				assert.ok(entry.saved.includes("# keep inline comment"));
			}
			const secret = dotenv.parse(entry.saved).BETTER_AUTH_SECRET;
			assert.ok(secret.length >= 32);
			assert.notEqual(secret, "shell-must-not-hide-placeholder");
			assert.ok(!entry.output.includes(secret));
			assert.equal(entry.savedAfterRerun, entry.saved);
		}
	});
});

describe("local configuration migrates the legacy secrets file without changing credentials or comments", () => {
	const source =
		'# My auth settings\nexport BETTER_AUTH_SECRET="already-configured-local-secret-12345" # keep this\n';
	let directory = "";
	let status: number | null = null;
	let stderr = "";

	before(() => {
		directory = mkdtempSync(join(tmpdir(), "stack-local-env-"));
		writeFileSync(join(directory, ".dev.vars"), source);
		const result = spawnSync(process.execPath, [script], {
			cwd: directory,
			encoding: "utf8",
		});
		status = result.status;
		stderr = result.stderr;
	});

	after(() => {
		if (directory) {
			rmSync(directory, { recursive: true, force: true });
		}
	});

	test("moves .dev.vars to .env verbatim", () => {
		const filename = join(directory, ".env");
		assert.equal(status, 0, stderr);
		assert.equal(readFileSync(filename, "utf8"), source);
		assert.equal(existsSync(join(directory, ".dev.vars")), false);
	});
});

// Wrangler and the Cloudflare Vite plugin read `.env` from the directory of
// the Worker config they are given, so `pnpm dev` only sees local secrets if
// the generated config sits beside `.env`.
describe("the generated local Worker config loads secrets from the project's .env", () => {
	let directory = "";
	let status: number | null = null;
	let stderr = "";

	before(() => {
		directory = mkdtempSync(join(tmpdir(), "stack-local-config-"));
		writeFileSync(
			join(directory, ".env"),
			'RESEND_API_KEY="re_local_only"\nEMAIL_TRANSPORT="resend"\n'
		);
		const result = spawnSync(process.execPath, [generator], {
			cwd: directory,
			encoding: "utf8",
		});
		status = result.status;
		stderr = result.stderr;
	});

	after(() => {
		if (directory) {
			rmSync(directory, { recursive: true, force: true });
		}
	});

	test("reads .env secrets through Wrangler dev vars resolution", () => {
		assert.equal(status, 0, stderr);
		// The same project-relative path, inside the temporary project.
		const configPath = join(
			directory,
			path.relative(process.cwd(), localConfigPath)
		);
		assert.ok(existsSync(configPath));
		const config = JSON.parse(readFileSync(configPath, "utf8"));
		const vars = unstable_getVarsForDev(
			configPath,
			undefined,
			config.vars,
			undefined,
			true
		);
		assert.deepEqual(vars.RESEND_API_KEY, {
			type: "secret_text",
			value: "re_local_only",
		});
		// .env overrides the committed local default (EMAIL_TRANSPORT=log).
		assert.deepEqual(vars.EMAIL_TRANSPORT, {
			type: "secret_text",
			value: "resend",
		});
	});
});
