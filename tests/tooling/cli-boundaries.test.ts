import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import type { SpawnSyncReturns } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after, before, describe } from "node:test";
import { z } from "zod";
import { featureFlags } from "../../src/contracts/feature-flags.ts";

// Run each CLI as a subprocess, the way pnpm starts it, to cover argv parsing,
// environment handling, exit codes and user-facing errors end to end.

const root = process.cwd();
const script = (name: string) => path.join(root, "scripts", name);
const tcpAddressSchema = z.object({ port: z.number() });

function createTempDir(prefix: string, cleanups: Array<() => void>): string {
	const directory = mkdtempSync(path.join(tmpdir(), prefix));
	cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
	return directory;
}

function runScript(
	name: string,
	args: ReadonlyArray<string>,
	options: { cwd?: string; env?: Record<string, string> } = {}
): SpawnSyncReturns<string> {
	return spawnSync(process.execPath, [script(name), ...args], {
		cwd: options.cwd ?? root,
		encoding: "utf8",
		env: { ...process.env, ...options.env },
		timeout: 60_000,
	});
}

function runBootstrapAsync(port: number) {
	return new Promise<{
		status: number | null;
		stdout: string;
		stderr: string;
	}>((resolve, reject) => {
		const child = spawn(
			process.execPath,
			[script("admin-bootstrap.ts"), "--url", `http://127.0.0.1:${port}`],
			{
				cwd: root,
				env: { ...process.env, BOOTSTRAP_SECRET: "the-secret" },
			}
		);
		let stdout = "";
		let stderr = "";
		child.stdout.on(
			"data",
			(chunk: Buffer) => (stdout += chunk.toString())
		);
		child.stderr.on(
			"data",
			(chunk: Buffer) => (stderr += chunk.toString())
		);
		child.on("error", reject);
		child.on("close", (status) => resolve({ status, stdout, stderr }));
	});
}

function assertUsageError(result: SpawnSyncReturns<string>, message: RegExp) {
	assert.equal(result.status, 2, result.stderr);
	assert.match(result.stderr, message);
	assert.match(result.stderr, /Usage:/);
}

const helpCases = [
	["ci-wait.ts", ["--help"]],
	["ship.ts", ["-h"]],
	["dev-server.ts", ["--help"]],
	["testing/prepare-e2e.ts", ["--help"]],
	["admin-bootstrap.ts", ["--help"]],
	["shot.ts", ["--help"]],
	["api.ts", ["-h"]],
	["demo-record.ts", ["--help"]],
	["proof.ts", ["--help"]],
	["flags.ts", ["--help"]],
	["secrets-switch.ts", ["--help"]],
] as const;

type UsageCase = {
	readonly name: string;
	readonly args: ReadonlyArray<string>;
	readonly env?: Record<string, string>;
	readonly message: RegExp;
};

const usageCases: ReadonlyArray<UsageCase> = [
	{
		name: "ci-wait.ts",
		args: ["--timeout", "Infinity"],
		message: /whole number/,
	},
	{ name: "ci-wait.ts", args: ["--timeout=0"], message: /at least 1/ },
	{ name: "ship.ts", args: ["7", "--dry-run"], message: /trunk mode/ },
	{
		name: "ship.ts",
		args: ["--require-reviews", "x"],
		message: /whole number/,
	},
	{ name: "proof.ts", args: ["--chek"], message: /--chek/ },
	{
		name: "proof.ts",
		args: ["--check", "--require-reviews", "x"],
		message: /whole number/,
	},
	{ name: "ship.ts", args: ["7", "--sqash"], message: /--sqash/ },
	{
		name: "dev-server.ts",
		args: ["start", "--port", "abc"],
		message: /--port/,
	},
	{
		name: "dev-server.ts",
		args: ["wait", "--timeout", "x"],
		message: /whole number/,
	},
	{
		name: "dev-server.ts",
		args: ["restart"],
		message: /Unknown command/,
	},
	{
		name: "testing/prepare-e2e.ts",
		args: ["now"],
		message: /Unexpected argument/,
	},
	{
		name: "testing/prepare-e2e.ts",
		args: [],
		env: { STACK_E2E_PORT: "80" },
		message: /STACK_E2E_PORT/,
	},
	{
		name: "admin-bootstrap.ts",
		args: ["--url", "https://app.company.com"],
		env: { BOOTSTRAP_SECRET: "" },
		message: /Set BOOTSTRAP_SECRET/,
	},
	{
		name: "admin-bootstrap.ts",
		args: ["--url", "http://app.example.com"],
		env: { BOOTSTRAP_SECRET: "s" },
		message: /must use https/,
	},
	{
		name: "admin-bootstrap.ts",
		args: ["--delivery", "sms"],
		message: /--delivery must be response or email/,
	},
	{
		name: "create-admin-local.mjs",
		args: ["--emial", "a@b.c"],
		message: /--emial/,
	},
	{ name: "shot.ts", args: [], message: /at least one path/ },
	{
		name: "shot.ts",
		args: ["x", "--viewport", "huge"],
		message: /--viewport/,
	},
	{ name: "api.ts", args: ["GET"], message: /method and a path/ },
	{ name: "api.ts", args: ["POST", "x", "{"], message: /JSON/ },
	{ name: "demo-record.ts", args: [], message: /Give a spec/ },
	{ name: "demo-record.ts", args: ["nope"], message: /No spec/ },
	{ name: "flags.ts", args: ["frob"], message: /Unknown command/ },
	{
		name: "flags.ts",
		args: ["on", "not-a-declared-flag"],
		message: /not declared/,
	},
	{ name: "secrets-switch.ts", args: [], message: /Name a phase/ },
	{
		name: "secrets-switch.ts",
		args: ["rotate"],
		message: /Unknown phase "rotate"/,
	},
	{
		name: "secrets-switch.ts",
		args: ["switch", "--execute", "--dry-run"],
		message: /exclude each other/,
	},
	{
		name: "secrets-switch.ts",
		args: ["store", "--allow-auth-window"],
		message: /apply to the switch phase/,
	},
	{
		name: "secrets-switch.ts",
		args: ["switch", "--expect-version", "v1"],
		message: /--expect-version takes a Worker version ID/,
	},
];

describe("CLI entry-point boundaries", () => {
	const cleanups: Array<() => void> = [];
	let flagsSync: SpawnSyncReturns<string> | undefined;
	let flagsList: SpawnSyncReturns<string> | undefined;
	let helpResults: Array<{ name: string; result: SpawnSyncReturns<string> }> =
		[];
	let usageResults: Array<{
		message: RegExp;
		result: SpawnSyncReturns<string>;
	}> = [];
	let secretsSwitchResults: Array<SpawnSyncReturns<string>> = [];
	let shipPlaceholder: SpawnSyncReturns<string> | undefined;
	let devStop: SpawnSyncReturns<string> | undefined;
	let devWait: SpawnSyncReturns<string> | undefined;
	let ciWaitPoll: SpawnSyncReturns<string> | undefined;
	let bootstrapPlaceholder: SpawnSyncReturns<string> | undefined;
	let bootstrapFirst:
		| { status: number | null; stdout: string; stderr: string }
		| undefined;
	let bootstrapSecond:
		| { status: number | null; stdout: string; stderr: string }
		| undefined;
	const bootstrapReceived: Array<{
		secret: string | undefined;
		body: string;
	}> = [];
	let doctorResult: SpawnSyncReturns<string> | undefined;

	before(async () => {
		// A port no browser run claims: only this test touches its store.
		const flagsEnv = { STACK_E2E_PORT: "65431" };
		cleanups.push(() =>
			rmSync(
				path.join(root, ".wrangler", "e2e", flagsEnv.STACK_E2E_PORT),
				{ recursive: true, force: true }
			)
		);
		flagsSync = runScript("flags.ts", ["sync", "--e2e"], { env: flagsEnv });
		flagsList = runScript("flags.ts", ["--e2e"], { env: flagsEnv });

		helpResults = helpCases.map(([name, args]) => ({
			name,
			result: runScript(name, args),
		}));
		usageResults = usageCases.map((entry) => ({
			message: entry.message,
			result: runScript(
				entry.name,
				entry.args,
				entry.env ? { env: entry.env } : {}
			),
		}));

		// A HOME without `wrangler login` state and no token: Wrangler answers
		// whoami locally, so this makes no Cloudflare request.
		const home = createTempDir("stack-switch-home-", cleanups);
		secretsSwitchResults = ["store", "create-secrets", "switch"].map(
			(phase) =>
				runScript("secrets-switch.ts", [phase], {
					env: {
						HOME: home,
						XDG_CONFIG_HOME: path.join(home, ".config"),
						CLOUDFLARE_API_TOKEN: "",
						CLOUDFLARE_API_KEY: "",
						CLOUDFLARE_EMAIL: "",
						WRANGLER_SEND_METRICS: "false",
					},
				})
		);

		shipPlaceholder = runScript("ship.ts", ["7"]);

		const devDir = createTempDir("stack-dev-cli-", cleanups);
		devStop = runScript("dev-server.ts", ["stop"], { cwd: devDir });
		// Port 9 (discard) refuses connections on any normal machine.
		devWait = runScript("dev-server.ts", ["wait", "--timeout", "1"], {
			cwd: devDir,
			env: { APP_URL: "http://127.0.0.1:9" },
		});

		// A fake gh on PATH stands in for GitHub: pending on the first poll,
		// green on the second (#24 regression).
		const bin = createTempDir("stack-fake-gh-", cleanups);
		const counter = path.join(bin, "polls");
		const gh = path.join(bin, "gh");
		writeFileSync(
			gh,
			`#!${process.execPath}
const fs = require("node:fs");
const polls = fs.existsSync(${JSON.stringify(counter)}) ? Number(fs.readFileSync(${JSON.stringify(counter)}, "utf8")) : 0;
fs.writeFileSync(${JSON.stringify(counter)}, String(polls + 1));
const status = polls === 0 ? "in_progress" : "completed";
const run = { id: 1, name: "fast", status, conclusion: polls === 0 ? null : "success", app: { slug: "github-actions" } };
process.stdout.write(JSON.stringify({ total_count: 1, check_runs: [run] }));
`
		);
		chmodSync(gh, 0o755);
		ciWaitPoll = runScript("ci-wait.ts", [], {
			env: { PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}` },
		});

		bootstrapPlaceholder = runScript("admin-bootstrap.ts", [], {
			env: { BOOTSTRAP_SECRET: "secret" },
		});

		const server = createServer((request: IncomingMessage, response) => {
			let body = "";
			request.on("data", (chunk: Buffer) => (body += chunk.toString()));
			request.on("end", () => {
				const rawSecret = request.headers["x-bootstrap-secret"];
				bootstrapReceived.push({
					secret: Array.isArray(rawSecret) ? undefined : rawSecret,
					body,
				});
				const first = bootstrapReceived.length === 1;
				response.writeHead(first ? 200 : 409, {
					"content-type": "application/json",
				});
				response.end(
					JSON.stringify(
						first
							? {
									ok: true,
									status: "bootstrapped",
									credential: {
										email: "owner@company.com",
										password:
											"generated-password-0123456789",
									},
								}
							: { ok: true, status: "already_bootstrapped" }
					)
				);
			});
		});
		await new Promise<void>((resolve) => {
			server.listen(0, "127.0.0.1", resolve);
		});
		cleanups.push(() => server.close());
		const { port } = tcpAddressSchema.parse(server.address());
		bootstrapFirst = await runBootstrapAsync(port);
		bootstrapSecond = await runBootstrapAsync(port);

		const doctorDir = createTempDir("stack-doctor-", cleanups);
		doctorResult = runScript("dev-doctor.mjs", [], { cwd: doctorDir });
	});

	after(() => {
		for (const cleanup of cleanups) {
			cleanup();
		}
	});

	test("flags sync and list run for real against a browser-test store", () => {
		assert.ok(flagsSync && flagsList);
		assert.equal(flagsSync.status, 0, flagsSync.stderr);
		const declared = Object.keys(featureFlags);
		assert.match(
			flagsSync.stdout,
			new RegExp(`${declared.length} declared flag`)
		);
		for (const key of declared) {
			assert.match(flagsSync.stdout, new RegExp(`created  ${key}`));
		}
		assert.equal(flagsList.status, 0, flagsList.stderr);
		assert.match(flagsList.stdout, /^Feature flags/);
		for (const key of declared) {
			assert.match(flagsList.stdout, new RegExp(`^${key} `, "m"));
			assert.match(flagsList.stdout, /local: serves /);
		}
		if (declared.length === 0) {
			assert.match(flagsList.stdout, /No flags declared/);
		}
	});

	test("each CLI prints help with exit 0 and rejects bad arguments with exit 2", () => {
		for (const { name, result } of helpResults) {
			assert.equal(result.status, 0, `${name}: ${result.stderr}`);
			assert.match(result.stdout, /^Usage:/);
		}
		for (const { message, result } of usageResults) {
			assertUsageError(result, message);
		}
	});

	test("secrets:switch with default arguments stops before any read when Wrangler has no credentials", () => {
		assert.equal(secretsSwitchResults.length, 3);
		for (const result of secretsSwitchResults) {
			assert.equal(result.status, 1, result.stdout + result.stderr);
			assert.match(
				result.stderr,
				/Wrangler has no Cloudflare credentials\. Set CLOUDFLARE_API_TOKEN .* or run `pnpm exec wrangler login`.*Nothing was read or changed\./
			);
			assert.doesNotMatch(result.stderr, /Usage:|\n\s+at /);
			assert.doesNotMatch(result.stdout, /Preflight|Building/);
		}
	});

	test("ship <pr> parses and stops at the placeholder production origin", () => {
		assert.ok(shipPlaceholder);
		assert.equal(shipPlaceholder.status, 1, shipPlaceholder.stderr);
		assert.match(
			shipPlaceholder.stderr,
			/Set deploymentCloudflare\.vars\.APP_URL/
		);
		assert.doesNotMatch(shipPlaceholder.stderr, /Usage:|\n\s+at /);
	});

	test("dev:stop and dev:wait run with their defaults from a checkout without a server", () => {
		assert.ok(devStop && devWait);
		assert.equal(devStop.status, 0, devStop.stderr);
		assert.match(devStop.stdout, /No dev server is running/);
		assert.equal(devWait.status, 1, devWait.stderr);
		assert.match(
			devWait.stderr,
			/Dev server at http:\/\/127\.0\.0\.1:9 was not healthy after 1\.\ds/
		);
	});

	test("ci:wait with default arguments keeps polling past the first pending result", () => {
		assert.ok(ciWaitPoll);
		assert.equal(ciWaitPoll.status, 0, ciWaitPoll.stderr);
		assert.match(
			ciWaitPoll.stdout,
			/pending\s+fast[\s\S]*pass\s+fast[\s\S]*CI passed\./
		);
	});

	test("admin:bootstrap with default arguments stops at the placeholder production origin", () => {
		assert.ok(bootstrapPlaceholder);
		assert.equal(
			bootstrapPlaceholder.status,
			1,
			bootstrapPlaceholder.stderr
		);
		assert.match(
			bootstrapPlaceholder.stderr,
			/Set deploymentCloudflare\.vars\.APP_URL/
		);
		assert.doesNotMatch(bootstrapPlaceholder.stderr, /Usage:|\n\s+at /);
	});

	test("admin:bootstrap prints the password once, then reports an already bootstrapped deployment", () => {
		assert.ok(bootstrapFirst && bootstrapSecond);
		assert.equal(bootstrapFirst.status, 0, bootstrapFirst.stderr);
		assert.match(bootstrapFirst.stdout, /Admin: +owner@company\.com/);
		assert.match(
			bootstrapFirst.stdout,
			/Password: generated-password-0123456789/
		);
		assert.match(
			bootstrapFirst.stdout,
			/Sign in: +http:\/\/127\.0\.0\.1:\d+\/app\/login/
		);
		assert.deepEqual(bootstrapReceived[0], {
			secret: "the-secret",
			body: '{"delivery":"response"}',
		});
		assert.equal(bootstrapSecond.status, 1);
		assert.match(bootstrapSecond.stderr, /already bootstrapped/);
		assert.doesNotMatch(bootstrapSecond.stdout, /Password/);
	});

	test("doctor warns that the template's production email cannot send and says what that disables", () => {
		assert.ok(doctorResult);
		assert.match(
			doctorResult.stdout,
			/WARN Production email is not configured: EMAIL_FROM uses the placeholder domain your-app\.example\./
		);
		assert.match(
			doctorResult.stdout,
			/invitations, password reset, email verification/
		);
		assert.match(doctorResult.stdout, /pnpm admin:bootstrap/);
		assert.match(doctorResult.stdout, /OK {3}Local email is log-only/);
	});
});
