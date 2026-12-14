import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { API_REQUEST_BYTES_MAX, parseApiOptions } from "../../scripts/api.ts";
import {
	parseDemoRecordOptions,
	parseDemoVideoEnv,
} from "../../scripts/demo-record.ts";
import { parseFlagsOptions } from "../../scripts/flags.ts";
import { LOCAL_FLAG_STORE } from "../../scripts/lib/flagship.ts";
import {
	parseShotOptions,
	SHOT_OUT_DIR_DEFAULT,
	SHOT_PATHS_MAX,
} from "../../scripts/shot.ts";
import { booleanFlag, numberFlag } from "../../src/contracts/feature-flags.ts";

const root = process.cwd();

test("shot options: app-relative paths, viewports, identities and bounds", () => {
	assert.deepEqual(parseShotOptions(["organizations"]), {
		kind: "run",
		options: {
			targets: [
				{ path: "/app/organizations", fileStem: "app-organizations" },
			],
			identity: { kind: "persona", persona: "admin" },
			viewports: [
				{ name: "desktop", width: 1440, height: 900, mobile: false },
			],
			outDir: SHOT_OUT_DIR_DEFAULT,
			fullPage: false,
			server: "dev",
		},
	});
	const parsed = parseShotOptions([
		"/",
		"/docs",
		"/app/organizations",
		"organizations",
		"a-b",
		"a/b",
		"--as",
		"Viewer",
		"--viewport",
		"phone",
		"--viewport=200x4096",
		"--full-page",
		"--e2e",
		"--out",
		"before",
	]);
	assert.equal(parsed.kind, "run");
	if (parsed.kind === "run") {
		assert.deepEqual(
			parsed.options.targets.map(
				(target) => `${target.path} ${target.fileStem}`
			),
			[
				"/ home",
				"/docs docs",
				"/app/organizations app-organizations",
				"/app/a-b app-a-b",
				"/app/a/b app-a-b-2",
			]
		);
		assert.deepEqual(parsed.options.identity, {
			kind: "persona",
			persona: "viewer",
		});
		assert.deepEqual(
			parsed.options.viewports.map((viewport) => viewport.name),
			["phone", "200x4096"]
		);
		assert.equal(parsed.options.server, "e2e");
		assert.equal(parsed.options.fullPage, true);
		assert.equal(parsed.options.outDir, "before");
	}
	const tooMany = Array.from(
		{ length: SHOT_PATHS_MAX + 1 },
		(_, i) => `p${i}`
	);
	assert.equal(parseShotOptions(tooMany.slice(1)).kind, "run");
	for (const [argv, message] of [
		[[], /at least one path/],
		[tooMany, /At most 20 paths/],
		[["x", "--viewport", "tablet"], /phone, desktop or <W>x<H>/],
		[["x", "--viewport", "199x800"], /width must be at least 200/],
		[["x", "--viewport", "800x4097"], /height must be at most 4096/],
		[
			[
				"x",
				"--viewport",
				"phone",
				"--viewport",
				"desktop",
				"--viewport",
				"1x1",
				"--viewport",
				"2x2",
			],
			/At most 3/,
		],
		[["x", "--as", "root"], /--as must be/],
		[["https://example.com/app"], /not a URL/],
		[["//example.com/app"], /not a URL/],
		[["has space"], /whitespace/],
		[[""], /cannot be empty/],
		[["x", "--out", ""], /--out cannot be empty/],
		[["x", "--fullpage"], /Unknown option '--fullpage'/],
	] as const) {
		assert.throws(() => parseShotOptions(argv), message);
	}
});

test("api options: methods, app-relative paths, JSON bodies and bounds", () => {
	assert.deepEqual(parseApiOptions(["get", "organizations"]), {
		kind: "run",
		options: {
			method: "GET",
			path: "/api/organizations",
			body: null,
			identity: { kind: "persona", persona: "admin" },
			server: "dev",
		},
	});
	const post = parseApiOptions([
		"POST",
		"/api/organizations?x=1",
		'{"name":"Studio"}',
		"--as",
		"owner@example.test",
		"--e2e",
	]);
	assert.deepEqual(post, {
		kind: "run",
		options: {
			method: "POST",
			path: "/api/organizations?x=1",
			body: '{"name":"Studio"}',
			identity: { kind: "email", email: "owner@example.test" },
			server: "e2e",
		},
	});
	const maxBody = JSON.stringify("x".repeat(API_REQUEST_BYTES_MAX - 2));
	assert.equal(parseApiOptions(["POST", "x", maxBody]).kind, "run");
	for (const [argv, message] of [
		[[], /Give a method and a path/],
		[["GET"], /Give a method and a path/],
		[["HEAD", "x"], /<METHOD> must be one of/],
		[["POST", "x", "{"], /not valid JSON/],
		[["POST", "x", `${maxBody} `], /at most 65536 bytes/],
		[["POST", "x", "{}", "extra"], /Unexpected argument: extra/],
		[["GET", "x", "--as", "nobody"], /--as must be/],
	] as const) {
		assert.throws(() => parseApiOptions(argv), message);
	}
});

test("demo:record options: spec names, single tests and the output file", () => {
	assert.deepEqual(parseDemoRecordOptions(["session"], root), {
		kind: "run",
		options: {
			spec: path.join("tests", "e2e", "session.spec.ts"),
			out: path.join(".wrangler", "recordings", "session.webm"),
		},
	});
	assert.deepEqual(
		parseDemoRecordOptions(
			["tests/e2e/smoke.spec.ts:12", "--out", "demo/smoke.webm"],
			root
		),
		{
			kind: "run",
			options: {
				spec: `${path.join("tests", "e2e", "smoke.spec.ts")}:12`,
				out: "demo/smoke.webm",
			},
		}
	);
	assert.equal(parseDemoVideoEnv(undefined), false);
	assert.equal(parseDemoVideoEnv("1"), true);
	assert.throws(() => parseDemoVideoEnv("yes"), /STACK_E2E_VIDEO/);
	for (const [argv, message] of [
		[[], /Give a spec/],
		[["nope"], /No spec "nope" in tests\/e2e\. Specs: .*session/],
		[["tests/e2e/organizations.ts"], /No spec/],
		// Escapes the checkout whatever its directory is named (CI checks out
		// into the-stack/the-stack, where "../the-stack/..." stays inside).
		[["../outside-checkout/tests/e2e/session.spec.ts"], /No spec/],
		[["session", "smoke"], /one spec at a time/],
		[["session", "--out", "demo.mp4"], /must end in \.webm/],
	] as const) {
		assert.throws(() => parseDemoRecordOptions(argv, root), message);
	}
});

test("flags options: list by default, sync, on/off targets and malformed input", () => {
	const metadata = {
		owner: "platform",
		description: "A test flag.",
		expires: "2027-01-01",
		exposure: "client",
	} as const;
	const registry = {
		"new-checkout": booleanFlag({ ...metadata, default: false }),
		"upload-limit": numberFlag({ ...metadata, default: 10 }),
	};
	const parse = (argv: ReadonlyArray<string>, env = {}) =>
		parseFlagsOptions(argv, env, registry);
	assert.deepEqual(parse([]), {
		kind: "run",
		options: { kind: "list", store: LOCAL_FLAG_STORE, subject: {} },
	});
	assert.deepEqual(
		parse(["list", "--user", "u-1", "--organization", "o_2"]),
		{
			kind: "run",
			options: {
				kind: "list",
				store: LOCAL_FLAG_STORE,
				subject: { userId: "u-1", organizationId: "o_2" },
			},
		}
	);
	assert.deepEqual(parse(["sync", "--reset"]), {
		kind: "run",
		options: { kind: "sync", store: LOCAL_FLAG_STORE, reset: true },
	});
	const on = parse(
		["on", "new-checkout", "--organization", "org-1", "--e2e"],
		{
			STACK_E2E_PORT: "4555",
		}
	);
	assert.equal(on.kind, "run");
	assert.ok(on.kind === "run" && on.options.kind === "serve");
	assert.deepEqual(on.options.target, { kind: "organization", id: "org-1" });
	assert.equal(on.options.variation, "on");
	assert.match(on.options.store.persistTo, /\.wrangler\/e2e\/4555\/state$/);
	assert.deepEqual(parse(["off", "new-checkout"]), {
		kind: "run",
		options: {
			kind: "serve",
			store: LOCAL_FLAG_STORE,
			key: "new-checkout",
			variation: "off",
			target: { kind: "everyone" },
		},
	});
	assert.deepEqual(parse(["--help"]), { kind: "help" });
	for (const [argv, message] of [
		[["frob"], /Unknown command/],
		[["on"], /Give the flag key/],
		[["on", "missing-flag"], /not declared/],
		[["on", "upload-limit"], /number flag/],
		[["on", "new-checkout", "extra"], /Unexpected argument/],
		[["on", "new-checkout", "--user", "a b"], /--user must be an ID/],
		[
			["on", "new-checkout", "--user", "a", "--organization", "b"],
			/not both/,
		],
		[["off", "new-checkout", "--user", "a"], /sync --reset/],
		[["list", "--reset"], /only applies to sync/],
		[["sync", "--user", "a"], /sync takes no/],
		[["list", "extra"], /Unexpected argument/],
		[["--usr", "a"], /--usr/],
	] as const) {
		assert.throws(() => parse(argv), message);
	}
	assert.throws(
		() => parse(["--e2e"], { STACK_E2E_PORT: "80" }),
		/STACK_E2E_PORT/
	);
});
