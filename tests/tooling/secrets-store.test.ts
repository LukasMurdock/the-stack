import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import type { SpawnSyncReturns } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after, before, describe } from "node:test";
import { deploymentCloudflare } from "../../config/cloudflare.mjs";
import { runWrangler } from "../../scripts/lib/flagship.ts";
import {
	artifactSecretProblems,
	DEFAULT_STORE_NAME,
	ensureSecretsStore,
	LIST_PAGE_SIZE,
	listSecretsStores,
	listStoreSecretNames,
	listStoreSecrets,
	parseWranglerTable,
	secretsConfigProblems,
	seedLocalSecrets,
} from "../../scripts/lib/secrets-store.ts";
import {
	expectedFromConfig,
	verifyArtifact,
} from "../../scripts/testing/deploy-artifact.ts";
import type { Artifact } from "../../scripts/testing/deploy-artifact.ts";
import {
	captureThrownError,
	fail,
	ok,
	OTHER_STORE_ID,
	productionLike,
	STORE_ID,
	table,
	tempDir,
} from "./secrets-store-fixtures.ts";

const root = path.resolve(import.meta.dirname, "../..");

test("the table parser reads Wrangler's real local Secrets Store listing", (t) => {
	const directory = tempDir(t, "stack-secrets-table-");
	const configPath = path.join(directory, "wrangler.json");
	writeFileSync(
		configPath,
		JSON.stringify({ name: "table-cli", compatibility_date: "2025-10-08" })
	);
	const persistTo = path.join(directory, "state");
	seedLocalSecrets(
		{
			persistTo,
			storeId: STORE_ID,
			configPath,
			secrets: { FIRST_SECRET: "one", SECOND_SECRET: "two" },
		},
		runWrangler
	);
	const listed = runWrangler([
		"secrets-store",
		"secret",
		"list",
		STORE_ID,
		"--persist-to",
		persistTo,
		"--config",
		configPath,
	]);
	assert.equal(listed.status, 0, listed.stderr);
	const rows = parseWranglerTable(listed.stdout);
	assert.deepEqual(
		rows.map((row) => row.Name),
		["FIRST_SECRET", "SECOND_SECRET"]
	);
	assert.ok(rows.every((row) => /^[0-9a-f]{32}$/.test(row.ID ?? "")));
	assert.deepEqual(parseWranglerTable("no table here"), []);
});

test("the config guard refuses plain secrets, env.ts and an unbound required secret", (t) => {
	const directory = tempDir(t, "stack-secrets-config-");
	assert.deepEqual(secretsConfigProblems(productionLike, directory), []);
	const problems = secretsConfigProblems(
		{
			name: "fixture-stack",
			secrets: { required: ["BETTER_AUTH_SECRET", "RESEND_API_KEY"] },
		},
		directory
	).join("\n");
	assert.match(
		problems,
		/plain Worker secrets \(secrets\.required: BETTER_AUTH_SECRET, RESEND_API_KEY\)/
	);
	assert.match(problems, /Void pins a live Worker's plain secrets/);
	assert.match(problems, /cannot upload FLAGS \(Flagship\) or ANALYTICS_SQL/);
	assert.match(problems, /Secrets Store/);
	assert.match(
		problems,
		/does not bind the required secret BETTER_AUTH_SECRET from Secrets Store/
	);
	writeFileSync(path.join(directory, "env.ts"), "export default {};\n");
	assert.match(
		secretsConfigProblems(productionLike, directory).join("\n"),
		/env\.ts declares an env schema/
	);
	// The template itself passes.
	assert.deepEqual(secretsConfigProblems(deploymentCloudflare, root), []);
});

test("the artifact guard refuses plain secrets and names bindings Void's pinned uploader cannot carry", () => {
	const clean = new Map([
		["FLAGS", "flagship"],
		["ANALYTICS_SQL", "analytics"],
		["BETTER_AUTH_SECRET", "secrets-store-secret"],
		["CORE_DB", "d1"],
	]);
	assert.deepEqual(artifactSecretProblems(clean), []);
	const pinned = artifactSecretProblems(
		new Map([...clean, ["LEGACY_KEY", "secret"]])
	);
	assert.match(
		pinned[0] ?? "",
		/plain secret bindings \(LEGACY_KEY: secret\)/
	);
	assert.deepEqual(pinned.slice(1), [
		"FLAGS is a flagship binding, which Void cannot upload while plain secrets are pinned.",
		"ANALYTICS_SQL is a analytics binding, which Void cannot upload while plain secrets are pinned.",
		"BETTER_AUTH_SECRET is a secrets-store-secret binding, which Void cannot upload while plain secrets are pinned.",
	]);
});

test("check:deploy compares Store bindings and fails an artifact with a plain secret", () => {
	const config = {
		name: "app",
		compatibility_date: "2025-10-08",
		secrets_store_secrets: productionLike.secrets_store_secrets,
		flagship: [{ binding: "FLAGS" }],
	};
	const expected = expectedFromConfig(config);
	assert.equal(
		expected.bindings.get("BETTER_AUTH_SECRET"),
		"secrets-store-secret"
	);
	const artifact: Artifact = {
		mainModule: "index.js",
		modules: new Map([["index.js", { type: "esm", source: "" }]]),
		bindings: new Map(expected.bindings),
		schedules: [],
	};
	assert.deepEqual(verifyArtifact(artifact, expected), []);
	const withPlain = new Map(expected.bindings);
	withPlain.set("BETTER_AUTH_SECRET", "secret");
	const problems = verifyArtifact(
		{ ...artifact, bindings: withPlain },
		expected
	).join("\n");
	assert.match(problems, /BETTER_AUTH_SECRET is a secret binding/);
	assert.match(problems, /plain secret bindings/);
	assert.match(
		problems,
		/FLAGS is a flagship binding, which Void cannot upload/
	);
});

describe("pnpm check:deploy plain-secrets guard", () => {
	let directory = "";
	let result: SpawnSyncReturns<string> | undefined;

	before(() => {
		directory = mkdtempSync(path.join(tmpdir(), "stack-secrets-check-"));
		writeFileSync(
			path.join(directory, "void.config.ts"),
			`export default ${JSON.stringify({
				cloudflare: {
					name: "fixture-stack",
					compatibility_date: "2025-10-08",
					secrets: { required: ["BETTER_AUTH_SECRET"] },
				},
			})};\n`
		);
		result = spawnSync(
			process.execPath,
			[path.join(root, "scripts/testing/deploy-artifact.ts")],
			{ cwd: directory, encoding: "utf8", timeout: 60_000 }
		);
	});

	after(() => {
		if (directory !== "") {
			rmSync(directory, { recursive: true, force: true });
		}
	});

	test("pnpm check:deploy refuses a config with plain secrets before building", () => {
		assert.ok(result);
		assert.equal(result.status, 1, result.stdout + result.stderr);
		assert.match(
			result.stderr,
			/would deploy plain Worker secrets:\n {2}- The config declares plain Worker secrets \(secrets\.required: BETTER_AUTH_SECRET\)/
		);
		assert.doesNotMatch(result.stdout, /as void deploy builds it/);
	});
});

test("the store is reused, created when the account has none, and never guessed among several", () => {
	const configPath = "/tmp/fixture/.void-wrangler.jsonc";
	const calls: Array<string> = [];
	const reused = ensureSecretsStore({ configPath }, (args) => {
		calls.push(args.slice(0, 3).join(" "));
		assert.ok(args.includes("--remote"));
		return ok(table([{ Name: "default_secrets_store", ID: STORE_ID }]));
	});
	assert.deepEqual(reused, { storeId: STORE_ID, action: "reused" });
	assert.deepEqual(calls, ["secrets-store store list"]);

	const created = ensureSecretsStore({ configPath }, (args) => {
		if (args[2] === "list") {
			return fail("✘ [ERROR] List request returned no stores.");
		}
		assert.deepEqual(args.slice(0, 4), [
			"secrets-store",
			"store",
			"create",
			DEFAULT_STORE_NAME,
		]);
		return ok(
			`🔐 Creating store... (Name: ${DEFAULT_STORE_NAME})\n✅ Created store! (Name: ${DEFAULT_STORE_NAME}, ID: ${OTHER_STORE_ID})\n`
		);
	});
	assert.deepEqual(created, { storeId: OTHER_STORE_ID, action: "created" });

	assert.throws(
		() =>
			ensureSecretsStore({ configPath }, () =>
				ok(
					table([
						{ Name: "one", ID: STORE_ID },
						{ Name: "two", ID: OTHER_STORE_ID },
					])
				)
			),
		/several Secrets Stores \(one a{32}, two b{32}\)\. Set store_id/
	);
	const authError = captureThrownError(() =>
		ensureSecretsStore({ configPath }, () =>
			fail("Authentication error [code: 10000]")
		)
	);
	assert.match(authError.message, /Authentication error/);
	assert.match(
		authError.message,
		/pnpm exec wrangler secrets-store store create default_secrets_store --remote/
	);
	assert.match(authError.message, /Secrets Store Write/);
});

test("store listings are read page by page within a bound", () => {
	const pages: Array<number> = [];
	const full = Array.from({ length: LIST_PAGE_SIZE }, (_, index) => ({
		Name: `SECRET_${index}`,
	}));
	const names = listStoreSecretNames(
		{ storeId: STORE_ID, configPath: "/tmp/c.json" },
		(args) => {
			const page = Number(args[args.indexOf("--page") + 1]);
			pages.push(page);
			if (page === 1) {
				return ok(table(full));
			}
			if (page === 2) {
				return ok(table([{ Name: "LAST" }]));
			}
			throw new Error("read past the last page");
		}
	);
	assert.deepEqual(pages, [1, 2]);
	assert.equal(names.size, LIST_PAGE_SIZE + 1);
	assert.ok(names.has("LAST"));
	assert.equal(
		listStoreSecretNames(
			{ storeId: STORE_ID, configPath: "/tmp/c.json" },
			() => fail("✘ [ERROR] List request returned no secrets.")
		).size,
		0
	);
	// The switch checks scopes too: a secret without "workers" cannot bind.
	assert.deepEqual(
		listStoreSecrets({ storeId: STORE_ID, configPath: "/tmp/c.json" }, () =>
			ok(
				table([
					{ Name: "A", ID: "1", Scopes: "workers, ai_gateway" },
					{ Name: "B", ID: "2", Scopes: "" },
				])
			)
		),
		[
			{ name: "A", scopes: ["workers", "ai_gateway"] },
			{ name: "B", scopes: [] },
		]
	);
});

test("listing stores is read-only and reports none, one or a failure", () => {
	const configPath = "/tmp/fixture/.void-wrangler.jsonc";
	assert.deepEqual(
		listSecretsStores({ configPath }, (args) => {
			assert.deepEqual(args.slice(0, 3), [
				"secrets-store",
				"store",
				"list",
			]);
			return fail("✘ [ERROR] List request returned no stores.");
		}),
		[]
	);
	assert.deepEqual(
		listSecretsStores({ configPath }, () =>
			ok(table([{ Name: "default_secrets_store", ID: STORE_ID }]))
		),
		[{ name: "default_secrets_store", id: STORE_ID }]
	);
	assert.throws(
		() =>
			listSecretsStores({ configPath }, () =>
				fail("Authentication error [code: 10000]")
			),
		/Listing Secrets Stores failed[\s\S]*Authentication error/
	);
});
