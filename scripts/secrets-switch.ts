// The one-time switch of a live Worker from plain secrets to Cloudflare
// Secrets Store, outside Void (which would pin the plain secrets) and with no
// sign-in outage. Every phase is a dry run (reads and a local build) unless
// --execute. The runbook is docs/DEPLOYMENT_GUIDE.md, "Switching a Worker
// that already has plain secrets".
//
//   store           Finds the account's store (or, with --execute, creates
//                   default_secrets_store) and records it in void.lock.json.
//   create-secrets  Creates each bound secret the store lacks with a new
//                   random value, written to Wrangler's stdin.
//   switch          Builds the Store-based Worker, uploads it as a version
//                   with no traffic, checks that it binds every secret from
//                   the Store and is ready on its preview URL, then deploys
//                   it at 100%. Cloudflare accepts Store bindings named like
//                   the live plain secrets, and the new version no longer
//                   has those plain secrets, so nothing fails in between.
//                   Only with --allow-auth-window, if Cloudflare refuses
//                   that upload: bridge, delete the plain secrets, deploy,
//                   with a short window in which sign-in fails closed.
//
// Cloudflare access is Wrangler's own (CLOUDFLARE_API_TOKEN or `wrangler
// login`), against the account `void connect` pinned in the generated config,
// as for `pnpm run deploy`. No secret value is printed or passed in argv.

import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { deploymentCloudflare } from "../config/cloudflare.mjs";
import { secretCreateCommand } from "../src/contracts/secrets.ts";
import {
	CommandError,
	isEntryPoint,
	parseCommandLine,
	runCli,
	UsageError,
} from "./lib/cli.ts";
import type { Command } from "./lib/cli.ts";
import { runWrangler } from "./lib/flagship.ts";
import { productionOrigin } from "./lib/release.ts";
import { ensureSecretsStore, listSecretsStores } from "./lib/secrets-store.ts";
import {
	BRIDGE_CONFIG,
	BUILT_CONFIG,
	deployVersion,
	fallback,
	removeLeftoverPlain,
	uploadStoreVersion,
	verifySwitch,
} from "./lib/secrets-switch-deploy.ts";
import {
	assertCredentials,
	git,
	loadApp,
	mustStream,
	printBookmarks,
	readUnusable,
	say,
	servingVersion,
	step,
	storeId,
	versionBindings,
	wrangler,
} from "./lib/secrets-switch-runtime.ts";
import type { SwitchApp } from "./lib/secrets-switch-runtime.ts";
import {
	bridgeConfig,
	plainSecretNames,
	preflightProblems,
	splitByValueSource,
	storeBindingsVerdict,
} from "./lib/secrets-switch.ts";
import type { StoreEntry } from "./lib/secrets-switch.ts";
import { recordSecretsStore } from "./provision-resources.mjs";

export {
	LIVE_TIMEOUT_MS,
	PREVIEW_READY_TIMEOUT_MS,
} from "./lib/secrets-switch-runtime.ts";

// Bytes of CSPRNG output per new secret: 43 base64url characters, above
// every minimum in src/contracts/secrets.ts.
export const NEW_SECRET_BYTES = 32;
const VERSION_PREFIX = /^[0-9a-f][0-9a-f-]{0,35}$/;

export const SECRETS_SWITCH_USAGE = `Usage: pnpm secrets:switch <store|create-secrets|switch> [options]

The one-time switch of a live Worker from plain secrets to Cloudflare Secrets
Store (docs/DEPLOYMENT_GUIDE.md, "Switching a Worker that already has plain
secrets"). A dry run (reads and a local build only) unless --execute.

  store                   Find (or create) the account's store and record it
                          in void.lock.json.
  create-secrets          Create each bound secret the store lacks with a new
                          random value (on Wrangler's stdin, never printed).
  switch                  Upload the Store-based Worker without traffic,
                          check it, then deploy it at 100%.

  --execute               Make the changes.
  --dry-run               The default; say it explicitly.
  --expect-version <id>   switch: refuse unless the live Worker serves this
                          version (a prefix is enough).
  --allow-auth-window     switch: if Cloudflare refuses Store bindings named
                          like the live plain secrets, bridge, delete them and
                          deploy, with a short window in which sign-in fails.
  -h, --help              Show this help.`;

export type SecretsSwitchPhase = "store" | "create-secrets" | "switch";
export type SecretsSwitchOptions = {
	readonly phase: SecretsSwitchPhase;
	readonly execute: boolean;
	readonly expectVersion: string | null;
	readonly allowAuthWindow: boolean;
};

function parsePhase(value: string | undefined): SecretsSwitchPhase {
	if (value === "store" || value === "create-secrets" || value === "switch") {
		return value;
	}
	throw new UsageError(
		value === undefined
			? "Name a phase: store, create-secrets or switch."
			: `Unknown phase "${value}": use store, create-secrets or switch.`
	);
}

export function parseSecretsSwitchOptions(
	argv: ReadonlyArray<string>
): Command<SecretsSwitchOptions> {
	const { values, positionals } = parseCommandLine(argv, {
		execute: { type: "boolean" },
		"dry-run": { type: "boolean" },
		"expect-version": { type: "string" },
		"allow-auth-window": { type: "boolean" },
		help: { type: "boolean", short: "h" },
	});
	if (values.help === true) {
		return { kind: "help" };
	}
	const [first, ...rest] = positionals;
	const phase = parsePhase(first);
	if (rest.length > 0) {
		throw new UsageError(`Unexpected argument: ${rest.join(" ")}.`);
	}
	if (values.execute === true && values["dry-run"] === true) {
		throw new UsageError("--execute and --dry-run exclude each other.");
	}
	const expectVersion = values["expect-version"] ?? null;
	if (expectVersion !== null && !VERSION_PREFIX.test(expectVersion)) {
		throw new UsageError(
			`--expect-version takes a Worker version ID or its prefix, got "${expectVersion}".`
		);
	}
	const allowAuthWindow = values["allow-auth-window"] === true;
	if (phase !== "switch" && (expectVersion !== null || allowAuthWindow)) {
		throw new UsageError(
			"--expect-version and --allow-auth-window apply to the switch phase."
		);
	}
	return {
		kind: "run",
		options: {
			phase,
			execute: values.execute === true,
			expectVersion,
			allowAuthWindow,
		},
	};
}

// 32 bytes from the CSPRNG, base64url.
export function newSecretValue(): string {
	return randomBytes(NEW_SECRET_BYTES).toString("base64url");
}

// --- Phase: store ----------------------------------------------------------------

function storePhase(app: SwitchApp, options: SecretsSwitchOptions): void {
	if (app.storeRecorded) {
		say(
			`void.lock.json already records store ${app.entries[0]?.store_id ?? "?"}. Next: pnpm secrets:switch create-secrets`
		);
		return;
	}
	step("Finding the account's Secrets Store (read-only)");
	const stores = listSecretsStores(
		{ configPath: app.configPath },
		runWrangler
	);
	for (const store of stores) {
		say(`  ${store.name} ${store.id}`);
	}
	if (!options.execute) {
		if (stores.length === 0) {
			say(
				"No store yet. --execute would create default_secrets_store and record it in void.lock.json."
			);
		} else if (stores.length === 1) {
			say("--execute would record it in void.lock.json.");
		} else {
			say(
				"Several stores: set store_id in config/cloudflare.mjs to the one to use."
			);
		}
		return;
	}
	const store = ensureSecretsStore(
		{ configPath: app.configPath },
		runWrangler
	);
	recordSecretsStore(app.root, app.configPath, store.storeId, app.persist);
	say(
		`${store.action === "created" ? "Created" : "Found"} store ${store.storeId}; recorded in void.lock.json. Commit and push void.lock.json, then: pnpm secrets:switch create-secrets`
	);
}

// --- Phase: create-secrets -------------------------------------------------------

function createSecret(app: SwitchApp, id: string, entry: StoreEntry) {
	step(`Creating ${entry.secret_name} (new value from the CSPRNG, on stdin)`);
	return mustStream(
		"pnpm",
		wrangler(
			"secrets-store",
			"secret",
			"create",
			id,
			"--name",
			entry.secret_name,
			"--scopes",
			"workers",
			"--comment",
			`${app.worker} ${entry.binding}`,
			"--remote",
			"--config",
			app.configPath
		),
		newSecretValue()
	);
}

async function createSecretsPhase(
	app: SwitchApp,
	options: SecretsSwitchOptions
) {
	const id = storeId(app);
	step(`Secrets in store ${id} (read-only: names and scopes)`);
	const { missing, unscoped } = readUnusable(app, id);
	if (unscoped.length > 0) {
		throw new CommandError(
			`${unscoped.map((entry) => entry.secret_name).join(", ")} lack the "workers" scope; add it in the dashboard (Secrets Store) and rerun.`
		);
	}
	const { generated, provided } = splitByValueSource(missing);
	for (const entry of generated) {
		say(`  missing, new random value  ${entry.secret_name}`);
	}
	for (const entry of provided) {
		say(
			`  missing, provider-issued   ${entry.secret_name}: ${secretCreateCommand(id, entry.secret_name)}`
		);
	}
	if (missing.length === 0) {
		say("Every bound secret exists. Next: pnpm secrets:switch switch");
		return;
	}
	if (!options.execute) {
		say(
			`--execute would create each random one on Wrangler's stdin. To keep a value you still have (an unchanged BETTER_AUTH_SECRET signs nobody out), create it yourself first: ${secretCreateCommand(id, "<name>")} prompts for it.`
		);
		return;
	}
	for (const entry of generated) {
		await createSecret(app, id, entry);
	}
	const after = readUnusable(app, id);
	const left = [...after.missing, ...after.unscoped];
	if (left.length > 0) {
		throw new CommandError(
			`Still missing: ${left.map((entry) => entry.secret_name).join(", ")}. Create provider-issued ones with the commands above (Wrangler prompts for the value), then rerun.`
		);
	}
	const signOut = generated.some(
		(entry) => entry.binding === "BETTER_AUTH_SECRET"
	);
	say(
		`Every bound secret exists.${signOut ? " BETTER_AUTH_SECRET is new: everyone signs in again after the switch." : ""} Next: pnpm secrets:switch switch`
	);
}

// --- Phase: switch -----------------------------------------------------------------

function cleanMain(): boolean {
	git(["fetch", "--quiet", "origin", "main"]);
	return (
		git(["status", "--porcelain"]) === "" &&
		git(["rev-parse", "--abbrev-ref", "HEAD"]) === "main" &&
		git(["rev-parse", "HEAD"]) === git(["rev-parse", "origin/main"])
	);
}

type Live = {
	readonly version: string | null;
	readonly switched: boolean;
	readonly problems: ReadonlyArray<string>;
};

function preflight(
	app: SwitchApp,
	options: SecretsSwitchOptions,
	clean: boolean
): Live {
	step("Preflight (read-only)");
	const version = servingVersion(app);
	const bindings = version === null ? [] : versionBindings(app, version);
	const plain = plainSecretNames(bindings);
	const bound = new Set(app.entries.map((entry) => entry.binding));
	let unusable = app.entries.map((entry) => entry.secret_name);
	if (app.storeRecorded) {
		const found = readUnusable(app, storeId(app));
		unusable = [...found.missing, ...found.unscoped].map(
			(entry) => entry.secret_name
		);
	}
	say(`  ${app.worker} serves ${version ?? "(split traffic)"}`);
	say(`  live plain secrets: ${plain.join(", ") || "none"}`);
	say(
		`  Store bindings to deploy: ${app.entries.map((entry) => `${entry.binding}=${entry.secret_name}`).join(", ")}`
	);
	return {
		version,
		switched:
			plain.length === 0 &&
			storeBindingsVerdict(app.entries, bindings).kind === "store",
		problems: preflightProblems({
			cleanMain: clean,
			storeRecorded: app.storeRecorded,
			unusableSecrets: unusable,
			unboundPlain: plain.filter((name) => !bound.has(name)),
			activeVersion: version,
			expectedVersion: options.expectVersion,
		}),
	};
}

// The build Void runs (`pnpm run check` proves Void's artifact first), as
// plain Wrangler uploads it, plus the bridge config for the fallback.
async function build(app: SwitchApp): Promise<void> {
	step(
		"Building: pnpm run check (Void's artifact, offline), then pnpm run build"
	);
	await mustStream("pnpm", ["run", "check"]);
	await mustStream("pnpm", ["run", "build"]);
	const built = z
		.record(z.string(), z.unknown())
		.parse(JSON.parse(readFileSync(BUILT_CONFIG, "utf8")));
	const store = z
		.array(
			z.looseObject({
				binding: z.string(),
				store_id: z.string(),
				secret_name: z.string(),
			})
		)
		.parse(built.secrets_store_secrets ?? []);
	const expected = app.entries.map(
		(entry) => `${entry.binding}=${entry.store_id}/${entry.secret_name}`
	);
	const actual = store.map(
		(entry) => `${entry.binding}=${entry.store_id}/${entry.secret_name}`
	);
	if (JSON.stringify(actual) !== JSON.stringify(expected)) {
		throw new CommandError(
			`${BUILT_CONFIG} binds ${actual.join(", ") || "nothing"} from the Store, not ${expected.join(", ")}.`
		);
	}
	writeFileSync(
		BRIDGE_CONFIG,
		`${JSON.stringify(bridgeConfig(built), null, 2)}\n`
	);
}

async function switchPhase(app: SwitchApp, options: SecretsSwitchOptions) {
	const origin = productionOrigin(deploymentCloudflare.vars.APP_URL);
	const clean = cleanMain();
	const live = preflight(app, options, clean);
	if (live.switched) {
		say(
			`\n${app.worker} binds every secret from the Store and has no plain secrets: the switch is done. Deploy with pnpm run deploy.`
		);
		return;
	}
	for (const problem of live.problems) {
		say(`  PROBLEM ${problem}`);
	}
	printBookmarks(app);
	say(
		`  Rollback while the old version keeps its plain secrets: pnpm exec wrangler rollback ${live.version ?? "<version>"} --name ${app.worker} --config ${path.relative(app.root, app.configPath)}`
	);
	await build(app);
	if (!options.execute) {
		say(
			`\nDry run complete${live.problems.length > 0 ? ` with ${live.problems.length} problem(s)` : ""}. --execute would: upload the Store-based version without traffic; if it binds every secret from the Store and is ready on its preview URL, deploy it at 100%; otherwise ${options.allowAuthWindow ? "bridge, delete the plain secrets and deploy" : "stop (--allow-auth-window takes the fallback)"}; then verify with anonymous probes.`
		);
		if (live.problems.length > 0) {
			process.exitCode = 1;
		}
		return;
	}
	if (live.problems.length > 0) {
		throw new CommandError(
			"Preflight failed; nothing was changed. Resolve the problems above."
		);
	}
	const direct = await uploadStoreVersion(app);
	if (direct !== null) {
		await deployVersion(app, direct);
	} else {
		await fallback(app, origin, live.version, options.allowAuthWindow);
	}
	await removeLeftoverPlain(app);
	await verifySwitch(app, origin, live.version);
}

async function main(options: SecretsSwitchOptions): Promise<void> {
	assertCredentials();
	if (!options.execute) {
		say("Dry run: reads and a local build only.");
	}
	const app = await loadApp();
	switch (options.phase) {
		case "store":
			return storePhase(app, options);
		case "create-secrets":
			return createSecretsPhase(app, options);
		case "switch":
			return switchPhase(app, options);
	}
}

if (isEntryPoint(import.meta.url)) {
	await runCli({
		usage: SECRETS_SWITCH_USAGE,
		parse: () => parseSecretsSwitchOptions(process.argv.slice(2)),
		run: main,
	});
}
