import assert from "node:assert/strict";
import test from "node:test";
import { parseAdminBootstrapOptions } from "../../scripts/admin-bootstrap.ts";
import {
	CI_WAIT_TIMEOUT_MINUTES_MAX,
	CI_WAIT_TIMEOUT_MS_DEFAULT,
	parseCiWaitOptions,
} from "../../scripts/ci-wait.ts";
import {
	DEV_PORT_DEFAULT,
	DEV_WAIT_TIMEOUT_SECONDS_DEFAULT,
	parseDevServerOptions,
} from "../../scripts/dev-server.ts";
import { parseProofOptions } from "../../scripts/proof.ts";
import {
	LIVE_WAIT_TIMEOUT_MS_DEFAULT,
	parseShipOptions,
} from "../../scripts/ship.ts";
import { parsePrepareE2EOptions } from "../../scripts/testing/prepare-e2e.ts";

// #24: the default --timeout was read as 30 ms instead of 30 minutes, inside
// the entry point that no test ran. These tests parse exactly what a user
// types for release, dev-server, proof, E2E and bootstrap CLIs.

test("ci:wait options: defaults, bounds and malformed input", () => {
	assert.deepEqual(parseCiWaitOptions([]), {
		kind: "run",
		options: {
			target: { kind: "ref", ref: "HEAD" },
			ciTimeoutMs: 30 * 60_000,
		},
	});
	assert.equal(CI_WAIT_TIMEOUT_MS_DEFAULT, 30 * 60_000);
	for (const argv of [
		["12", "--timeout", "5"],
		["--timeout=5", "#12"],
	]) {
		assert.deepEqual(parseCiWaitOptions(argv), {
			kind: "run",
			options: {
				target: { kind: "pr", number: 12 },
				ciTimeoutMs: 300_000,
			},
		});
	}
	const max = String(CI_WAIT_TIMEOUT_MINUTES_MAX);
	const parsedMax = parseCiWaitOptions(["--timeout", max]);
	assert.equal(
		parsedMax.kind === "run" && parsedMax.options.ciTimeoutMs,
		CI_WAIT_TIMEOUT_MINUTES_MAX * 60_000
	);
	assert.deepEqual(parseCiWaitOptions(["-h"]), { kind: "help" });
	for (const [argv, message] of [
		[["--timeout", "0"], /at least 1/],
		[["--timeout", String(CI_WAIT_TIMEOUT_MINUTES_MAX + 1)], /at most/],
		[["--timeout", "Infinity"], /whole number/],
		[["--timeout", "0.5"], /whole number/],
		[["--timeout", ""], /whole number/],
		[["--timeout"], /argument missing/],
		[["--timout", "5"], /Unknown option '--timout'/],
		[["a", "b"], /at most one/],
		[["#0"], /positive integer/],
	] as const) {
		assert.throws(() => parseCiWaitOptions(argv), message);
	}
});

test("ship options: trunk by default, PR mode with a number, malformed input", () => {
	assert.deepEqual(parseShipOptions([]), {
		kind: "run",
		options: {
			mode: "trunk",
			requireReviewsCount: 0,
			dryRun: false,
			liveTimeoutMs: LIVE_WAIT_TIMEOUT_MS_DEFAULT,
		},
	});
	assert.deepEqual(parseShipOptions(["--dry-run", "--require-reviews=2"]), {
		kind: "run",
		options: {
			mode: "trunk",
			requireReviewsCount: 2,
			dryRun: true,
			liveTimeoutMs: LIVE_WAIT_TIMEOUT_MS_DEFAULT,
		},
	});
	assert.deepEqual(parseShipOptions(["7"]), {
		kind: "run",
		options: {
			mode: "pr",
			pullRequestNumber: 7,
			mergeMethod: "merge",
			ciTimeoutMs: 30 * 60_000,
			liveTimeoutMs: LIVE_WAIT_TIMEOUT_MS_DEFAULT,
		},
	});
	const squash = parseShipOptions(["#7", "--squash", "--timeout=10"]);
	assert.equal(squash.kind, "run");
	assert.equal(squash.kind === "run" && squash.options.mode, "pr");
	if (squash.kind === "run" && squash.options.mode === "pr") {
		assert.equal(squash.options.mergeMethod, "squash");
		assert.equal(squash.options.ciTimeoutMs, 600_000);
	}
	for (const [argv, message] of [
		[["main"], /must be a pull request number/],
		[["7", "8"], /Expected at most one <pr>/],
		[["--squash"], /--squash only applies with a <pr>/],
		[["--timeout", "5"], /--timeout only applies with a <pr>/],
		[["7", "--dry-run"], /--dry-run only applies to trunk mode/],
		[["7", "--require-reviews", "1"], /--require-reviews only applies/],
		[["--require-reviews", "33"], /at most 32/],
		[["--require-reviews=-1"], /whole number/],
		[["--dry-run=yes"], /does not take an argument/],
		[["7", "--sqash"], /Unknown option '--sqash'/],
		[["7", "--squash", "--rebase"], /Choose one merge method/],
		[["7", "--timeout", "x"], /whole number/],
	] as const) {
		assert.throws(() => parseShipOptions(argv), message);
	}
});

test("dev-server options: commands, defaults and malformed input", () => {
	assert.deepEqual(parseDevServerOptions([]), {
		kind: "run",
		options: { command: "start", port: DEV_PORT_DEFAULT, astroArgs: [] },
	});
	assert.deepEqual(parseDevServerOptions(["wait"]), {
		kind: "run",
		options: {
			command: "wait",
			devWaitTimeoutMs: DEV_WAIT_TIMEOUT_SECONDS_DEFAULT * 1000,
		},
	});
	assert.deepEqual(parseDevServerOptions(["stop"]), {
		kind: "run",
		options: { command: "stop" },
	});
	// astro dev flags are validated and forwarded exactly as typed.
	const forwarded = ["--port=4400", "--host", "--open"];
	assert.deepEqual(parseDevServerOptions(["start", ...forwarded]), {
		kind: "run",
		options: { command: "start", port: 4400, astroArgs: forwarded },
	});
	const hostAddress = parseDevServerOptions(["start", "--host", "0.0.0.0"]);
	assert.equal(hostAddress.kind, "run");
	for (const [argv, message] of [
		[["start", "--port", "abc"], /--port must be a whole number/],
		[["start", "--port", "0"], /at least 1/],
		[["start", "--port", "65536"], /at most 65535/],
		[["start", "--bogus"], /Unknown option '--bogus'/],
		[["wait", "--timeout", "abc"], /whole number/],
		[["wait", "--timeout", "0"], /at least 1/],
		[["stop", "now"], /Unexpected argument/],
		[["restart"], /Unknown command: restart/],
	] as const) {
		assert.throws(() => parseDevServerOptions(argv), message);
	}
});

test("prepare-e2e options come from STACK_E2E_PORT and STACK_E2E_REBUILD", () => {
	assert.deepEqual(parsePrepareE2EOptions([], {}), {
		kind: "run",
		options: { port: 4322, rebuild: false },
	});
	assert.deepEqual(
		parsePrepareE2EOptions([], {
			STACK_E2E_PORT: "65535",
			STACK_E2E_REBUILD: "1",
		}),
		{ kind: "run", options: { port: 65_535, rebuild: true } }
	);
	assert.deepEqual(parsePrepareE2EOptions([], { STACK_E2E_PORT: "1024" }), {
		kind: "run",
		options: { port: 1024, rebuild: false },
	});
	for (const [argv, env, message] of [
		[[], { STACK_E2E_PORT: "1023" }, /between 1024 and 65535/],
		[[], { STACK_E2E_PORT: "65536" }, /between 1024 and 65535/],
		[[], { STACK_E2E_PORT: "0x10e2" }, /between 1024 and 65535/],
		[[], { STACK_E2E_REBUILD: "yes" }, /STACK_E2E_REBUILD/],
		[["extra"], {}, /Unexpected argument/],
	] as const) {
		assert.throws(() => parsePrepareE2EOptions(argv, env), message);
	}
});

test("proof options: one mode, its own flags, and a rev", () => {
	assert.deepEqual(parseProofOptions([]), {
		kind: "run",
		options: { mode: "run", skipE2e: false, keep: false },
	});
	assert.deepEqual(parseProofOptions(["--skip-e2e", "--keep"]), {
		kind: "run",
		options: { mode: "run", skipE2e: true, keep: true },
	});
	assert.deepEqual(parseProofOptions(["--check"]), {
		kind: "run",
		options: {
			mode: "check",
			rev: "HEAD",
			allowSkippedE2e: false,
			requireReviewsCount: 0,
		},
	});
	assert.deepEqual(
		parseProofOptions([
			"--check",
			"main~1",
			"--allow-skipped-e2e",
			"--require-reviews",
			"2",
		]),
		{
			kind: "run",
			options: {
				mode: "check",
				rev: "main~1",
				allowSkippedE2e: true,
				requireReviewsCount: 2,
			},
		}
	);
	assert.deepEqual(parseProofOptions(["--show", "abc123"]), {
		kind: "run",
		options: { mode: "show", rev: "abc123" },
	});
	assert.deepEqual(parseProofOptions(["--add-review", "r.json"]), {
		kind: "run",
		options: { mode: "add-review", rev: "HEAD", reviewFile: "r.json" },
	});
	assert.deepEqual(parseProofOptions(["-h"]), { kind: "help" });
	for (const [argv, message] of [
		[["--check", "--show"], /Choose one of --check, --show/],
		[["--check", "--skip-e2e"], /--skip-e2e only applies when running/],
		[["--show", "--keep"], /--keep only applies when running/],
		[["--allow-skipped-e2e"], /only applies with --check/],
		[["--check", "--require-reviews=-1"], /whole number/],
		[["--check", "--require-reviews", "33"], /at most 32/],
		[["--check", "a", "b"], /at most one rev/],
		[["HEAD~1"], /always runs on HEAD/],
		[["--add-review"], /argument missing/],
		[["--skip-e2e=yes"], /does not take an argument/],
		[["--chek"], /Unknown option '--chek'/],
	] as const) {
		assert.throws(() => parseProofOptions(argv), message);
	}
});

test("admin:bootstrap options: defaults, origins and malformed input", () => {
	const env = { BOOTSTRAP_SECRET: "secret" };
	assert.deepEqual(
		parseAdminBootstrapOptions([], env, "https://app.company.com/app"),
		{
			kind: "run",
			options: {
				origin: "https://app.company.com",
				delivery: "response",
				secret: "secret",
			},
		}
	);
	for (const url of [
		"http://localhost:4321",
		"http://127.0.0.1:8787",
		"https://x.company.com",
	]) {
		assert.equal(
			parseAdminBootstrapOptions(
				["--url", url, "--delivery", "email"],
				env,
				""
			).kind,
			"run",
			url
		);
	}
	for (const [argv, message] of [
		[["--url", "ftp://x.company.com"], /must use https/],
		[["--url", "http://10.0.0.1"], /must use https/],
		[["--url", "nope"], /must be an origin/],
		[["--delivery", "both"], /--delivery/],
		[["extra"], /Unexpected argument/],
	] as const) {
		assert.throws(
			() =>
				parseAdminBootstrapOptions(
					argv,
					env,
					"https://app.company.com"
				),
			message
		);
	}
	assert.throws(
		() => parseAdminBootstrapOptions([], {}, "https://app.company.com"),
		/Set BOOTSTRAP_SECRET/
	);
});
