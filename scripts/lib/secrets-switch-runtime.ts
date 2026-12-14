import { spawn, spawnSync } from "node:child_process";
import path from "node:path";
import { SECRETS_STORE_ID_UNPROVISIONED } from "../../config/cloudflare.mjs";
import { CommandError } from "./cli.ts";
import { runWrangler } from "./flagship.ts";
import { LIVE_CONFIRMATIONS_COUNT, parseHealth } from "./release.ts";
import { listStoreSecrets } from "./secrets-store.ts";
import {
	activeVersion,
	parseBookmark,
	parseLoggedIn,
	parseVersionBindings,
	readinessProblem,
	unusableSecrets,
} from "./secrets-switch.ts";
import type { LiveBinding, StoreEntry } from "./secrets-switch.ts";
import { loadVoidProvisioning } from "./void-cloudflare.ts";
import { normalizeVoidLock } from "./void-lock.ts";
import { readCloudflareConfig } from "../provision-resources.mjs";

// A new version's preview URL can take a few seconds to answer.
export const PREVIEW_READY_TIMEOUT_MS = 2 * 60_000;
// Until production serves the deployed version LIVE_CONFIRMATIONS_COUNT
// times in a row.
export const LIVE_TIMEOUT_MS = 5 * 60_000;
const POLL_INTERVAL_MS = 3000;
const REQUEST_TIMEOUT_MS = 10_000;

export function step(message: string): void {
	process.stdout.write(`\n==> ${message}\n`);
}

export function say(message: string): void {
	process.stdout.write(`${message}\n`);
}

export function git(args: ReadonlyArray<string>): string {
	const result = spawnSync("git", args, { encoding: "utf8" });
	if (result.error !== undefined) {
		throw result.error;
	}
	if (result.status !== 0) {
		throw new CommandError(
			`git ${args.join(" ")} failed: ${result.stderr.trim()}`
		);
	}
	return result.stdout.trim();
}

export type Streamed = {
	readonly status: number | null;
	readonly output: string;
};

// Runs a command with its output shown and kept. `input` goes to stdin and is
// never shown: secret values travel only this way.
export function stream(
	command: string,
	args: ReadonlyArray<string>,
	input = ""
): Promise<Streamed> {
	return new Promise((resolve, reject) => {
		const child = spawn(command, [...args], {
			stdio: ["pipe", "pipe", "pipe"],
		});
		let output = "";
		child.stdout.on("data", (chunk: Buffer) => {
			output += chunk.toString();
			process.stdout.write(chunk);
		});
		child.stderr.on("data", (chunk: Buffer) => {
			output += chunk.toString();
			process.stderr.write(chunk);
		});
		child.on("error", reject);
		child.on("close", (status) => resolve({ status, output }));
		child.stdin.end(input);
	});
}

export async function mustStream(
	command: string,
	args: ReadonlyArray<string>,
	input = ""
): Promise<string> {
	const result = await stream(command, args, input);
	if (result.status !== 0) {
		throw new CommandError(
			`${command} ${args.join(" ")} exited with ${result.status ?? "a signal"}.`
		);
	}
	return result.output;
}

export const wrangler = (...args: Array<string>) => [
	"exec",
	"wrangler",
	...args,
];

// A read through Wrangler; its output is parsed, not shown.
function read(args: ReadonlyArray<string>, what: string): string {
	const result = runWrangler(args);
	if (result.status !== 0) {
		throw new CommandError(
			`${what} failed (wrangler ${args.slice(0, 3).join(" ")}):\n${(result.stderr || result.stdout).trim().slice(-2000)}`
		);
	}
	return result.stdout;
}

export type SwitchApp = {
	readonly root: string;
	readonly configPath: string;
	readonly worker: string;
	readonly entries: ReadonlyArray<StoreEntry>;
	readonly databases: ReadonlyArray<string>;
	readonly storeRecorded: boolean;
	readonly persist: (root: string) => void;
};

const unprovisioned = (entry: StoreEntry) =>
	entry.store_id === SECRETS_STORE_ID_UNPROVISIONED;

// The production config as deploy sees it: void.config.ts merged with the
// IDs void.lock.json records, written to the generated config Wrangler reads.
export async function loadApp(): Promise<SwitchApp> {
	const root = process.cwd();
	normalizeVoidLock(root);
	const sdk = await loadVoidProvisioning();
	const configPath = sdk.materializeCloudflareConfig(root);
	const config = readCloudflareConfig(configPath);
	const entries = config.secrets_store_secrets ?? [];
	if (entries.length === 0) {
		throw new CommandError(
			"The production config binds no secrets from Secrets Store (productionSecretNames in config/cloudflare.mjs)."
		);
	}
	// Wrangler reads the account from the generated config; the built and
	// bridge configs it uploads may not carry it, and with several accounts
	// a non-interactive Wrangler would stop to ask.
	if (config.account_id !== undefined && !process.env.CLOUDFLARE_ACCOUNT_ID) {
		process.env.CLOUDFLARE_ACCOUNT_ID = config.account_id;
	}
	return {
		root,
		configPath,
		worker: config.name,
		entries,
		databases: (config.d1_databases ?? []).map((db) => db.binding),
		storeRecorded: !entries.some(unprovisioned),
		persist: sdk.persistCloudflareConfig,
	};
}

export function assertCredentials(): void {
	const result = runWrangler(["whoami", "--json"]);
	if (!result.stdout.includes('"loggedIn"')) {
		throw new CommandError(
			`wrangler whoami failed:\n${(result.stderr || result.stdout).trim().slice(-2000)}`
		);
	}
	if (!parseLoggedIn(result.stdout)) {
		throw new CommandError(
			"Wrangler has no Cloudflare credentials. Set CLOUDFLARE_API_TOKEN (the token `pnpm run deploy` uses) or run `pnpm exec wrangler login`, then rerun. Nothing was read or changed."
		);
	}
}

export function storeId(app: SwitchApp): string {
	const ids = new Set(app.entries.map((entry) => entry.store_id));
	const [only] = ids;
	if (!app.storeRecorded || only === undefined) {
		throw new CommandError(
			"void.lock.json records no Secrets Store yet; run `pnpm secrets:switch store` first."
		);
	}
	if (ids.size > 1) {
		throw new CommandError(
			`The config binds from several stores (${[...ids].join(", ")}); the switch handles one.`
		);
	}
	return only;
}

export function readUnusable(app: SwitchApp, id: string) {
	return unusableSecrets(
		app.entries,
		listStoreSecrets(
			{ storeId: id, configPath: app.configPath },
			runWrangler
		)
	);
}

export function servingVersion(app: SwitchApp): string | null {
	return activeVersion(
		read(
			[
				"deployments",
				"status",
				"--name",
				app.worker,
				"--json",
				"--config",
				app.configPath,
			],
			`Reading ${app.worker}'s deployment`
		)
	);
}

export function versionBindings(
	app: SwitchApp,
	versionId: string
): ReadonlyArray<LiveBinding> {
	return parseVersionBindings(
		read(
			[
				"versions",
				"view",
				versionId,
				"--name",
				app.worker,
				"--json",
				"--config",
				app.configPath,
			],
			`Reading version ${versionId}`
		)
	);
}

export function printBookmarks(app: SwitchApp): void {
	step(
		"D1 Time Travel bookmarks (read-only), to restore data to this moment"
	);
	for (const database of app.databases) {
		const result = runWrangler([
			"d1",
			"time-travel",
			"info",
			database,
			"--json",
			"--config",
			app.configPath,
		]);
		if (result.status !== 0) {
			say(
				`  ${database}: unavailable (${(result.stderr || result.stdout).trim().split("\n").at(-1) ?? "no output"})`
			);
			continue;
		}
		const bookmark = parseBookmark(result.stdout);
		say(
			`  ${database}: ${bookmark}\n    restore: pnpm exec wrangler d1 time-travel restore ${database} --bookmark=${bookmark} --config ${path.relative(app.root, app.configPath)}`
		);
	}
}

export type Probe = { readonly status: number; readonly body: string };

export async function probe(url: string): Promise<Probe> {
	const response = await fetch(url, {
		headers: { "cache-control": "no-cache" },
		signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
	});
	return { status: response.status, body: await response.text() };
}

export async function probeOrThrow(url: string): Promise<Probe> {
	try {
		return await probe(url);
	} catch (error: unknown) {
		throw new CommandError(`GET ${url} failed: ${describe(error)}`, {
			cause: error,
		});
	}
}

export function describe(cause: unknown): string {
	return cause instanceof Error ? cause.message : String(cause);
}

const sleep = (ms: number) =>
	new Promise<void>((resolve) => {
		setTimeout(resolve, ms);
	});

// Polls a version's preview URL until readiness proves every required secret
// resolved there, or the deadline passes.
export async function waitUntilReady(origin: string): Promise<void> {
	const deadlineMs = Date.now() + PREVIEW_READY_TIMEOUT_MS;
	let last = "no answer yet";
	while (Date.now() < deadlineMs) {
		try {
			const ready = await probe(`${origin}/api/readiness`);
			const problem = readinessProblem(ready.status, ready.body);
			if (problem === null) {
				say(
					`  ${origin}/api/readiness: 200, secrets.missingRequired []`
				);
				return;
			}
			last = problem;
		} catch (error: unknown) {
			// Expected while the preview URL comes up; reported at the deadline.
			last = describe(error);
		}
		await sleep(POLL_INTERVAL_MS);
	}
	throw new CommandError(`${origin} is not ready: ${last}.`);
}

// Polls /api/health until production serves `version` several times in a row.
export async function waitUntilServing(
	origin: string,
	version: string
): Promise<void> {
	const deadlineMs = Date.now() + LIVE_TIMEOUT_MS;
	let confirmations = 0;
	let last = "no answer yet";
	while (Date.now() < deadlineMs) {
		try {
			const health = parseHealth(
				(await probe(`${origin}/api/health`)).body
			);
			last =
				health.kind === "served"
					? `version ${health.version}`
					: health.reason;
			confirmations =
				health.kind === "served" && health.version === version
					? confirmations + 1
					: 0;
		} catch (error: unknown) {
			// Expected while the deploy propagates; reported at the deadline.
			last = describe(error);
			confirmations = 0;
		}
		if (confirmations >= LIVE_CONFIRMATIONS_COUNT) {
			return;
		}
		await sleep(POLL_INTERVAL_MS);
	}
	throw new CommandError(
		`${origin} did not serve ${version} in time (${last}).`
	);
}
