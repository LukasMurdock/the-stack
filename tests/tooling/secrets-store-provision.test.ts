import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import type { WranglerResult } from "../../scripts/lib/flagship.ts";
import {
	provisionSecretsStore,
	readCloudflareConfig,
} from "../../scripts/provision-resources.mjs";
import {
	captureThrownError,
	fail,
	ok,
	productionLike,
	STORE_ID,
	table,
	tempDir,
} from "./secrets-store-fixtures.ts";

type FakeAccount = {
	readonly stores: ReadonlyArray<string>;
	readonly secrets: ReadonlyArray<string>;
	readonly workerSecrets: ReadonlyArray<string> | "no-worker";
};

function fakeAccount(account: FakeAccount, calls: Array<string>) {
	return (args: ReadonlyArray<string>): WranglerResult => {
		calls.push(args.slice(0, 3).join(" "));
		if (args[0] === "secret" && args[1] === "list") {
			if (account.workerSecrets === "no-worker") {
				return fail(
					"This Worker does not exist on your account. [code: 10007]"
				);
			}
			return ok(
				JSON.stringify(
					account.workerSecrets.map((name) => ({
						name,
						type: "secret_text",
					}))
				)
			);
		}
		if (args[1] === "store" && args[2] === "list") {
			return ok(
				table(
					account.stores.map((id, index) => ({
						Name: `s${index}`,
						ID: id,
					}))
				)
			);
		}
		if (args[1] === "secret" && args[2] === "list") {
			if (account.secrets.length === 0) {
				return fail("List request returned no secrets.");
			}
			return ok(table(account.secrets.map((Name) => ({ Name }))));
		}
		throw new Error(`Unexpected wrangler call: ${args.join(" ")}`);
	};
}

type MaterializedSecretsConfig = typeof productionLike & {
	readonly secrets?: { readonly required: ReadonlyArray<string> };
};

function writeMaterialized(
	directory: string,
	config: MaterializedSecretsConfig
): string {
	const configPath = path.join(directory, ".void-wrangler.jsonc");
	writeFileSync(
		configPath,
		`// void:managed-queues:v1:abc\n${JSON.stringify(config)}\n`
	);
	return configPath;
}

test("deploy records the account's store, and stops with the command for each missing secret", (t) => {
	const directory = tempDir(t, "stack-secrets-provision-");
	const persisted: Array<string> = [];
	const persist = (dir: string) => persisted.push(dir);
	const calls: Array<string> = [];

	let configPath = writeMaterialized(directory, productionLike);
	const missingError = captureThrownError(() =>
		provisionSecretsStore(
			directory,
			configPath,
			persist,
			fakeAccount(
				{
					stores: [STORE_ID],
					secrets: ["OTHER"],
					workerSecrets: [],
				},
				calls
			)
		)
	);
	assert.match(
		missingError.message,
		/missing FIXTURE_STACK_BETTER_AUTH_SECRET \(bound as BETTER_AUTH_SECRET\)/
	);
	assert.match(
		missingError.message,
		new RegExp(
			`pnpm exec wrangler secrets-store secret create ${STORE_ID} --name FIXTURE_STACK_BETTER_AUTH_SECRET --scopes workers --remote`
		)
	);
	assert.deepEqual(persisted, [], "nothing is recorded before secrets exist");

	calls.length = 0;
	const store = provisionSecretsStore(
		directory,
		configPath,
		persist,
		fakeAccount(
			{
				stores: [STORE_ID],
				secrets: ["FIXTURE_STACK_BETTER_AUTH_SECRET"],
				workerSecrets: "no-worker",
			},
			calls
		)
	);
	assert.deepEqual(store, { storeId: STORE_ID, action: "reused" });
	assert.deepEqual(persisted, [directory]);
	assert.match(
		readFileSync(configPath, "utf8"),
		/^\/\/ void:managed-queues:v1:abc\n/
	);
	const resolved = readCloudflareConfig(configPath);
	assert.deepEqual(resolved.secrets_store_secrets, [
		{ ...productionLike.secrets_store_secrets[0], store_id: STORE_ID },
	]);
	assert.deepEqual(calls, [
		"secrets-store store list",
		"secrets-store secret list",
		"secret list --name",
	]);

	// A recorded store ID is reused without listing stores.
	calls.length = 0;
	assert.equal(
		provisionSecretsStore(
			directory,
			configPath,
			persist,
			fakeAccount(
				{
					stores: [],
					secrets: ["FIXTURE_STACK_BETTER_AUTH_SECRET"],
					workerSecrets: [],
				},
				calls
			)
		),
		undefined
	);
	assert.deepEqual(calls, [
		"secrets-store secret list",
		"secret list --name",
	]);

	// A Worker deployed with plain secrets needs the one-time switch.
	configPath = writeMaterialized(directory, productionLike);
	const plainError = captureThrownError(() =>
		provisionSecretsStore(
			directory,
			configPath,
			persist,
			fakeAccount(
				{
					stores: [STORE_ID],
					secrets: ["FIXTURE_STACK_BETTER_AUTH_SECRET"],
					workerSecrets: ["BETTER_AUTH_SECRET", "RESEND_API_KEY"],
				},
				calls
			)
		)
	);
	assert.match(
		plainError.message,
		/fixture-stack has plain Worker secrets: BETTER_AUTH_SECRET, RESEND_API_KEY/
	);
	assert.match(plainError.message, /pnpm secrets:switch create-secrets/);
	assert.match(plainError.message, /pnpm secrets:switch switch/);
	// Deleting plain secrets first is the sign-in outage the switch avoids.
	assert.doesNotMatch(plainError.message, /wrangler secret delete/);
	// The store was still recorded, so the switch's build binds it.
	assert.equal(
		readCloudflareConfig(configPath).secrets_store_secrets?.[0]?.store_id,
		STORE_ID
	);

	configPath = writeMaterialized(directory, {
		...productionLike,
		secrets: { required: ["BETTER_AUTH_SECRET"] },
	});
	assert.throws(
		() =>
			provisionSecretsStore(directory, configPath, persist, () => {
				throw new Error("no Wrangler call for a refused config");
			}),
		/plain Worker secrets \(secrets\.required: BETTER_AUTH_SECRET\)/
	);
});
