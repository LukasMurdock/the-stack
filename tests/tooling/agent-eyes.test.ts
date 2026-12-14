import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after, before, describe } from "node:test";
import { z } from "zod";
import { API_RESPONSE_BYTES_MAX } from "../../scripts/api.ts";

// `pnpm shot` and `pnpm api` run as subprocesses, exactly as pnpm starts
// them, from a scratch checkout whose .astro/dev.json points at a stand-in
// server. The stand-in implements just the Better Auth sign-in and a few
// pages and endpoints, so these tests cover argv parsing, credential
// lookup, sign-in, cookies, path resolution and reporting end to end.

const SESSION_COOKIE = "better-auth.session_token=signed-in-token";
const ADMIN = { email: "admin@example.test", password: "local-admin-pass" };
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47]);

type Seen = { pageCookies: Record<string, boolean> };

function signedIn(request: IncomingMessage): boolean {
	return (request.headers.cookie ?? "").includes(SESSION_COOKIE);
}

async function readBody(request: IncomingMessage): Promise<string> {
	const chunks: Array<Buffer> = [];
	for await (const chunk of request) {
		chunks.push(Buffer.from(chunk));
	}
	return Buffer.concat(chunks).toString("utf8");
}

function html(response: ServerResponse, body: string, status = 200) {
	response.writeHead(status, { "content-type": "text/html" });
	response.end(`<!doctype html><html><body>${body}</body></html>`);
}

type JsonPayload =
	| { readonly code: string }
	| { readonly user: { readonly email: string } }
	| { readonly error: string }
	| { readonly organizations: ReadonlyArray<{ readonly name: string }> };

function json(response: ServerResponse, status: number, value: JsonPayload) {
	response.writeHead(status, { "content-type": "application/json" });
	response.end(JSON.stringify(value));
}

async function handle(
	request: IncomingMessage,
	response: ServerResponse,
	seen: Seen
) {
	const url = new URL(request.url ?? "/", "http://stand-in");
	const route = `${request.method} ${url.pathname}`;
	if (url.pathname.startsWith("/app/")) {
		seen.pageCookies[url.pathname] = signedIn(request);
	}
	switch (route) {
		case "POST /api/auth/sign-in/email": {
			const body: unknown = JSON.parse(await readBody(request));
			const ok = JSON.stringify(body) === JSON.stringify(ADMIN);
			if (!ok) {
				return json(response, 401, {
					code: "INVALID_EMAIL_OR_PASSWORD",
				});
			}
			response.setHeader(
				"set-cookie",
				`${SESSION_COOKIE}; Path=/; HttpOnly`
			);
			return json(response, 200, { user: { email: ADMIN.email } });
		}
		case "GET /api/organizations":
			if (!signedIn(request)) {
				return json(response, 401, { error: "no" });
			}
			return json(response, 200, { organizations: [{ name: "Studio" }] });
		case "POST /api/echo": {
			const payload = await readBody(request);
			JSON.parse(payload);
			response.writeHead(201, { "content-type": "application/json" });
			return response.end(payload);
		}
		case "GET /api/large":
			response.writeHead(200, { "content-type": "application/json" });
			return response.end("x".repeat(API_RESPONSE_BYTES_MAX + 10));
		case "GET /app/clean":
			return html(response, "<h1>Clean</h1>");
		case "GET /app/broken":
			return html(
				response,
				`<h1>Broken</h1><script>console.error("boom"); fetch("/api/missing");</script>`
			);
		case "GET /app/throws":
			return html(
				response,
				`<h1>Throws</h1><script>throw new Error("kaboom");</script>`
			);
		default:
			return html(response, "Not found", 404);
	}
}

const tcpAddressSchema = z.object({ port: z.number() });

async function startStandIn(cleanups: Array<() => void>) {
	const seen: Seen = { pageCookies: {} };
	const server: Server = createServer((request, response) => {
		void (async () => {
			try {
				await handle(request, response, seen);
			} catch (error) {
				response.writeHead(500);
				response.end(String(error));
			}
		})();
	});
	await new Promise<void>((resolve) => {
		server.listen(0, "127.0.0.1", resolve);
	});
	cleanups.push(() => server.close());
	const { port } = tcpAddressSchema.parse(server.address());
	const checkout = mkdtempSync(path.join(tmpdir(), "stack-agent-eyes-"));
	cleanups.push(() => rmSync(checkout, { recursive: true, force: true }));
	mkdirSync(path.join(checkout, ".astro"));
	mkdirSync(path.join(checkout, ".wrangler"));
	// This test process stands in for the dev server's PID, so it is alive.
	writeFileSync(
		path.join(checkout, ".astro", "dev.json"),
		JSON.stringify({
			pid: process.pid,
			url: `http://127.0.0.1:${port}/`,
		})
	);
	writeFileSync(
		path.join(checkout, ".wrangler", ".admin-password"),
		JSON.stringify({ ...ADMIN, createdAt: new Date(0).toISOString() })
	);
	return { checkout, seen };
}

type RunResult = {
	status: number | null;
	stdout: string;
	stderr: string;
};

// Asynchronous: the stand-in server runs in this process and must keep
// answering while the CLI runs.
function run(
	script: string,
	args: ReadonlyArray<string>,
	cwd: string
): Promise<RunResult> {
	const child = spawn(
		process.execPath,
		[path.resolve("scripts", script), ...args],
		{ cwd, stdio: ["ignore", "pipe", "pipe"] }
	);
	let stdout = "";
	let stderr = "";
	child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
	child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
	return new Promise<RunResult>((resolve, reject) => {
		child.once("error", reject);
		child.once("close", (status) => resolve({ status, stdout, stderr }));
	});
}

describe("pnpm api and pnpm shot", () => {
	const cleanups: Array<() => void> = [];
	const badArgCases = [
		[["FETCH", "organizations"], /<METHOD> must be one of/],
		[["POST", "echo", "{not json"], /not valid JSON/],
		[["GET", "http://example.com/api"], /not a URL/],
		[["GET"], /Give a method and a path/],
		[["GET", "x", "--as", "nobody"], /--as must be/],
	] as const;

	let apiOk: RunResult | undefined;
	let apiAnonymous: RunResult | undefined;
	let apiEcho: RunResult | undefined;
	let apiLarge: RunResult | undefined;
	let badArgResults: Array<{
		args: ReadonlyArray<string>;
		message: RegExp;
		result: RunResult;
	}> = [];
	let apiPersona: RunResult | undefined;
	let apiStranger: RunResult | undefined;
	let shotCleanOut = "";
	let shotCleanResult: RunResult | undefined;
	let shotCleanSeen: Seen = { pageCookies: {} };
	let shotFailOut = "";
	let shotFailResult: RunResult | undefined;
	let shotFailSeen: Seen = { pageCookies: {} };
	let noServerResults: Array<RunResult> = [];

	before(async () => {
		const apiStandIn = await startStandIn(cleanups);
		apiOk = await run(
			"api.ts",
			["GET", "organizations"],
			apiStandIn.checkout
		);
		apiAnonymous = await run(
			"api.ts",
			["GET", "/api/organizations", "--as", "anonymous"],
			apiStandIn.checkout
		);
		apiEcho = await run(
			"api.ts",
			["post", "echo", '{"a":[1,2]}'],
			apiStandIn.checkout
		);
		apiLarge = await run("api.ts", ["GET", "large"], apiStandIn.checkout);

		const badStandIn = await startStandIn(cleanups);
		badArgResults = [];
		for (const [args, message] of badArgCases) {
			badArgResults.push({
				args,
				message,
				result: await run("api.ts", args, badStandIn.checkout),
			});
		}
		apiPersona = await run(
			"api.ts",
			["GET", "x", "--as", "viewer"],
			badStandIn.checkout
		);
		apiStranger = await run(
			"api.ts",
			["GET", "x", "--as", "someone@example.test"],
			badStandIn.checkout
		);

		const shotClean = await startStandIn(cleanups);
		shotCleanSeen = shotClean.seen;
		shotCleanOut = path.join(shotClean.checkout, "shots");
		shotCleanResult = await run(
			"shot.ts",
			[
				"clean",
				"/app/broken",
				"--viewport",
				"phone",
				"--viewport",
				"640x480",
				"--out",
				shotCleanOut,
			],
			shotClean.checkout
		);

		const shotFail = await startStandIn(cleanups);
		shotFailSeen = shotFail.seen;
		shotFailOut = path.join(shotFail.checkout, "shots");
		shotFailResult = await run(
			"shot.ts",
			["/tickets", "throws", "--as", "anonymous", "--out", shotFailOut],
			shotFail.checkout
		);

		const empty = mkdtempSync(
			path.join(tmpdir(), "stack-agent-eyes-empty-")
		);
		cleanups.push(() => rmSync(empty, { recursive: true, force: true }));
		noServerResults = [
			await run("shot.ts", ["organizations"], empty),
			await run("api.ts", ["GET", "organizations"], empty),
		];
	});

	after(() => {
		for (const cleanup of cleanups) {
			cleanup();
		}
	});

	test("pnpm api signs in as the local admin and prints the JSON answer", () => {
		assert.ok(apiOk && apiAnonymous && apiEcho && apiLarge);
		assert.equal(apiOk.status, 0, apiOk.stderr);
		assert.match(apiOk.stderr, /^HTTP 200 OK {2}GET \/api\/organizations/m);
		assert.deepEqual(JSON.parse(apiOk.stdout), {
			organizations: [{ name: "Studio" }],
		});
		assert.match(apiOk.stdout, /\n {2}"organizations"/);

		assert.equal(apiAnonymous.status, 1);
		assert.match(apiAnonymous.stderr, /answered HTTP 401/);

		assert.equal(apiEcho.status, 0, apiEcho.stderr);
		assert.deepEqual(JSON.parse(apiEcho.stdout), { a: [1, 2] });

		assert.equal(apiLarge.status, 0, apiLarge.stderr);
		assert.equal(apiLarge.stdout.length, API_RESPONSE_BYTES_MAX + 1);
		assert.match(apiLarge.stderr, /truncated at 1048576 bytes/);
	});

	test("pnpm api rejects bad arguments and unknown identities before any request", () => {
		assert.ok(apiPersona && apiStranger);
		for (const { args, message, result } of badArgResults) {
			assert.equal(
				result.status,
				2,
				`${args.join(" ")}: ${result.stderr}`
			);
			assert.match(result.stderr, message);
			assert.match(result.stderr, /Usage: pnpm api/);
		}
		assert.equal(apiPersona.status, 1);
		assert.match(
			apiPersona.stderr,
			/exists only in isolated browser-test state; add --e2e/
		);
		assert.equal(apiStranger.status, 1);
		assert.match(
			apiStranger.stderr,
			/Only the local admin's password is known/
		);
	});

	test("pnpm shot writes signed-in PNGs and warns about console errors and failed requests", () => {
		assert.ok(shotCleanResult);
		assert.equal(shotCleanResult.status, 0, shotCleanResult.stderr);
		for (const file of [
			"app-clean.phone.png",
			"app-clean.640x480.png",
			"app-broken.phone.png",
			"app-broken.640x480.png",
		]) {
			const png = readFileSync(path.join(shotCleanOut, file));
			assert.deepEqual(png.subarray(0, 4), PNG_SIGNATURE, file);
		}
		assert.match(
			shotCleanResult.stdout,
			/^200 \/app\/clean {2}-> {2}.*app-clean\.phone\.png \(\d+ KB\)$/m
		);
		assert.match(shotCleanResult.stdout, /warning: console error: boom/);
		assert.match(
			shotCleanResult.stdout,
			/warning: HTTP 404 GET \/api\/missing/
		);
		// Chromium's own "Failed to load resource" line duplicates the request.
		assert.doesNotMatch(shotCleanResult.stdout, /Failed to load resource/);
		assert.match(
			shotCleanResult.stdout,
			/2 of 4 pages logged console errors/
		);
		assert.deepEqual(shotCleanSeen.pageCookies, {
			"/app/clean": true,
			"/app/broken": true,
		});
	});

	test("pnpm shot fails for pages that did not load or threw, and points stray paths at /app", () => {
		assert.ok(shotFailResult);
		assert.equal(shotFailResult.status, 1, shotFailResult.stderr);
		assert.match(
			shotFailResult.stdout,
			/error: page answered HTTP 404 \(app pages are under \/app/
		);
		assert.match(shotFailResult.stdout, /error: uncaught: kaboom/);
		assert.match(
			shotFailResult.stderr,
			/2 of 2 pages did not load or threw/
		);
		assert.ok(existsSync(path.join(shotFailOut, "tickets.desktop.png")));
		assert.ok(existsSync(path.join(shotFailOut, "app-throws.desktop.png")));
		assert.deepEqual(shotFailSeen.pageCookies, { "/app/throws": false });
	});

	test("pnpm shot and pnpm api explain how to start a server when none is running", () => {
		assert.equal(noServerResults.length, 2);
		for (const result of noServerResults) {
			assert.equal(result.status, 1, result.stderr);
			assert.match(
				result.stderr,
				/No dev server is running for this checkout/
			);
			assert.match(result.stderr, /--e2e/);
			assert.doesNotMatch(result.stderr, /\n\s+at /);
		}
	});
});
