import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import type { SpawnSyncReturns } from "node:child_process";
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after, before, describe } from "node:test";
import { e2ePaths } from "../../scripts/testing/e2e.ts";

const PREVIEW_SCRIPT = path.resolve("scripts/preview.mjs");
const PREVIEW_TIMEOUT_MS = 60_000;

// A fake `pnpm exec astro preview` that does what Void 1.1 does when Astro
// loads its config (copy .void/preview-deploy-config.json over Astro's deploy
// pointer), then records the pointer Astro would read.
const FAKE_PNPM = `#!${process.execPath}
const { copyFileSync, readFileSync, writeFileSync } = require("node:fs");
copyFileSync(".void/preview-deploy-config.json", ".wrangler/deploy/config.json");
writeFileSync("served.json", readFileSync(".wrangler/deploy/config.json"));
`;

function createCheckout() {
	const root = mkdtempSync(path.join(tmpdir(), "stack-preview-"));
	const bin = path.join(root, "bin");
	mkdirSync(bin);
	writeFileSync(path.join(bin, "pnpm"), FAKE_PNPM);
	chmodSync(path.join(bin, "pnpm"), 0o755);
	mkdirSync(path.join(root, ".void"));
	// The checkout's last build, e.g. `pnpm build` for deployment.
	writeFileSync(
		path.join(root, ".void", "preview-deploy-config.json"),
		'{"configPath":"../../dist/server/wrangler.json"}'
	);
	const run = (env: Record<string, string>) =>
		spawnSync(process.execPath, [PREVIEW_SCRIPT, "--port", "1"], {
			cwd: root,
			encoding: "utf8",
			timeout: PREVIEW_TIMEOUT_MS,
			env: {
				...process.env,
				PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}`,
				...env,
			},
		});
	const served = () => readFileSync(path.join(root, "served.json"), "utf8");
	const cleanup = () => rmSync(root, { recursive: true, force: true });
	return { root, run, served, cleanup };
}

describe("pnpm preview", () => {
	const own = '{"configPath":"../e2e/4399/dist/server/wrangler.json"}';
	const cleanups: Array<() => void> = [];
	let e2eResult: SpawnSyncReturns<string> | undefined;
	let e2eServed = "";
	let defaultResult: SpawnSyncReturns<string> | undefined;
	let defaultServed = "";

	before(() => {
		const e2eCheckout = createCheckout();
		cleanups.push(e2eCheckout.cleanup);
		const port = 4399;
		const { deployConfig } = e2ePaths(port, e2eCheckout.root);
		mkdirSync(path.dirname(deployConfig), { recursive: true });
		writeFileSync(deployConfig, own);
		e2eResult = e2eCheckout.run({
			STACK_E2E: "1",
			STACK_E2E_PORT: String(port),
		});
		e2eServed = e2eCheckout.served();

		const defaultCheckout = createCheckout();
		cleanups.push(defaultCheckout.cleanup);
		defaultResult = defaultCheckout.run({ STACK_E2E: "" });
		defaultServed = defaultCheckout.served();
	});

	after(() => {
		for (const cleanup of cleanups) {
			cleanup();
		}
	});

	test("a browser-test preview serves its port's build, not the checkout's last build", () => {
		assert.ok(e2eResult);
		assert.equal(e2eResult.status, 0, e2eResult.stderr);
		assert.equal(e2eServed, own);
	});

	test("pnpm preview serves the checkout's last build", () => {
		assert.ok(defaultResult);
		assert.equal(defaultResult.status, 0, defaultResult.stderr);
		assert.equal(
			defaultServed,
			'{"configPath":"../../dist/server/wrangler.json"}'
		);
	});
});
