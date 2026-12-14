import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { z } from "zod";
import { hc } from "hono/client";
import type { ApiType } from "../../src/worker/api";
import { jsonOrThrow } from "../../src/react-app/api";
import { REPLAY_CHUNK_TARGET_BYTES } from "../../src/contracts/turret-ingest";
import { turretReplayChunkSchema } from "../../src/contracts/turret";
import { signOut } from "./account-menu";

function failingReplayModule(
	failure:
		| "recorder initialization"
		| "plugin initialization"
		| "serialization"
) {
	return `
		export function getRecordConsolePlugin() {
			if (${JSON.stringify(failure)} === "plugin initialization")
				throw new Error("Plugin setup failed");
			return {};
		}
		export function record({ emit }) {
			if (${JSON.stringify(failure)} === "recorder initialization")
				throw new Error("Recorder setup failed");
			const data = {};
			data.circular = data;
			emit({type: 2, timestamp: Date.now(), data});
			// A dropped event must stop capture before another can be buffered.
			emit({type: 2, timestamp: Date.now(), data: {}});
			return () => { document.body.dataset.recorderStopped = "true"; };
		}
	`;
}

async function fillViewerLogin(page: Page) {
	await page.goto("/app/login");
	await page.getByLabel("Email", { exact: true }).fill("viewer@example.test");
	await page
		.getByLabel("Password", { exact: true })
		.fill("Browser-test-password-123!");
}

function waitForBlockedPost(page: Page) {
	return page.waitForResponse(
		(response) =>
			new URL(response.url()).pathname.endsWith("/blocked") &&
			response.request().method() === "POST"
	);
}

async function verifyBlockedReasonAndActiveSession(
	page: Page,
	blockedPromise: ReturnType<typeof waitForBlockedPost>,
	expectedReason: string
) {
	const response = await blockedPromise;
	expect(response.ok()).toBe(true);
	expect(JSON.parse(response.request().postData() ?? "null").reason).toBe(
		expectedReason
	);
	await expect(
		page.getByText("Turret session: active", { exact: false })
	).toBeVisible();
}

async function verifyTelemetryAndSignOut(page: Page) {
	const errorResponse = page.waitForResponse(
		(response) =>
			new URL(response.url()).pathname.endsWith("/error") &&
			response.request().method() === "POST"
	);
	await page
		.getByRole("button", { name: "Report UI error", exact: true })
		.click();
	expect((await errorResponse).ok()).toBe(true);
	await page.getByRole("button", { name: "Feedback", exact: true }).click();
	await expect(
		page.getByPlaceholder("What happened? What did you expect?")
	).toHaveAttribute("maxlength", "4000");
	await expect(page.getByPlaceholder("email@domain.com")).toHaveAttribute(
		"maxlength",
		"320"
	);
	await page
		.getByPlaceholder("What happened? What did you expect?")
		.fill("Feedback after the recorder stopped.");
	const feedbackResponse = page.waitForResponse(
		(response) =>
			new URL(response.url()).pathname.endsWith("/feedback") &&
			response.request().method() === "POST"
	);
	await page.getByRole("button", { name: "Send", exact: true }).click();
	expect((await feedbackResponse).ok()).toBe(true);
	await page.keyboard.press("Escape");
	await expect(page.getByRole("dialog")).not.toBeVisible();
	await page
		.getByRole("button", { name: "Clicked 0 times", exact: true })
		.click();
	await expect(
		page.getByRole("button", { name: "Clicked 1 times", exact: true })
	).toBeVisible();
	await signOut(page);
	await page.getByRole("link", { name: "Home", exact: true }).click();
	await expect(
		page.getByText("Turret session: inactive", { exact: false })
	).toBeVisible();
	await expect(
		page.getByRole("button", { name: "Report UI error", exact: true })
	).toBeDisabled();
}

test("authenticated replay uploads survive a real Worker and R2 round trip", async ({
	request,
	baseURL,
}) => {
	if (!baseURL) {
		throw new Error("The Worker base URL is required.");
	}
	const signIn = await request.post("/api/auth/sign-in/email", {
		headers: { Origin: baseURL },
		data: {
			email: "admin@example.test",
			password: "Browser-test-password-123!",
		},
	});
	expect(signIn.ok()).toBe(true);
	const { token } = z
		.object({ token: z.string() })
		.parse(await signIn.json());
	const admin = hc<ApiType>(`${baseURL}/api`, {
		headers: { authorization: `Bearer ${token}`, Origin: baseURL },
	});
	const initialized = await jsonOrThrow(
		await admin.turret["replay-session"].init.$post({
			json: {
				journey_id: "rpc-round-trip",
				initial_url: `${baseURL}/app`,
			},
		})
	);
	const upload = hc<ApiType>(`${baseURL}/api`, {
		headers: { Origin: baseURL },
	});
	const session = upload.turret["replay-session"][":id"];
	const param = { id: initialized.session_id };
	const chunk = {
		seq: 0,
		events: [{ type: 2, timestamp: 123, data: { node: {} } }],
		ts_start: 123,
		ts_end: 123,
	};
	await jsonOrThrow(
		await session.chunk.$post({
			param,
			header: { authorization: `Bearer ${initialized.upload_token}` },
			json: chunk,
		})
	);
	// Identical retries acknowledge the existing commit. Different contents must
	// never replace the object or produce another metadata row.
	await jsonOrThrow(
		await session.chunk.$post({
			param,
			header: { authorization: `Bearer ${initialized.upload_token}` },
			json: chunk,
		})
	);
	const conflict = await session.chunk.$post({
		param,
		header: { authorization: `Bearer ${initialized.upload_token}` },
		json: { ...chunk, events: [] },
	});
	expect(conflict.status).toBe(409);
	const reader = admin.internal.turret["replay-session"][":id"];
	const stored = await jsonOrThrow(
		await reader.chunk[":seq"].$get({
			param: { ...param, seq: "0" },
		}),
		turretReplayChunkSchema
	);
	expect(stored).toEqual(chunk);
	const metadata = await jsonOrThrow(await reader.chunks.$get({ param }));
	expect(metadata.chunks).toHaveLength(1);
	const meta = await jsonOrThrow(await reader.meta.$get({ param }));
	expect(meta.session.chunkCount).toBe(1);
	const dashboard = await jsonOrThrow(
		await admin.internal.turret.dashboard.$get({ query: {} })
	);
	expect(dashboard.usersWithRetainedReplays24h).toBeGreaterThanOrEqual(1);
	expect(dashboard).not.toHaveProperty("activeUsersDeltaPct");

	const fingerprint = `rpc-triage-${crypto.randomUUID()}`;
	const ts = Date.now();
	await jsonOrThrow(
		await session.error.$post({
			param,
			header: { authorization: `Bearer ${initialized.upload_token}` },
			json: {
				ts,
				source: "client",
				message: "RPC triage round trip",
				fingerprint,
			},
		})
	);
	const erroredSession = await jsonOrThrow(await reader.meta.$get({ param }));
	expect(erroredSession.session.hasError).toBe(true);
	expect(erroredSession.session.errorCount).toBe(1);
	const triage = admin.internal.turret.issue[":fingerprint"];
	const issueParam = { fingerprint };
	const before = await jsonOrThrow(await triage.$get({ param: issueParam }));
	expect(before.issue.sample).toMatchObject({
		sessionId: initialized.session_id,
		source: "client",
		message: "RPC triage round trip",
		ts,
	});
	await Promise.all([
		triage
			.$patch({ param: issueParam, json: { status: "resolved" } })
			.then((response) => jsonOrThrow(response)),
		triage
			.$patch({ param: issueParam, json: { title: "Investigate RPC" } })
			.then((response) => jsonOrThrow(response)),
	]);
	const after = await jsonOrThrow(await triage.$get({ param: issueParam }));
	expect(after.issue.status).toBe("resolved");
	expect(after.issue.title).toBe("Investigate RPC");
	expect(after.issue.sample).toEqual(before.issue.sample);
	expect(after.issue.resolvedAt).not.toBeNull();
	// Recurrence after resolution reopens the issue through the real Worker.
	await jsonOrThrow(
		await session.error.$post({
			param,
			header: { authorization: `Bearer ${initialized.upload_token}` },
			json: {
				ts: (after.issue.resolvedAt ?? 0) + 1,
				source: "client",
				message: "RPC triage round trip",
				fingerprint,
			},
		})
	);
	const regressed = await jsonOrThrow(
		await triage.$get({ param: issueParam })
	);
	expect(regressed.issue.status).toBe("open");
	expect(regressed.issue.regressedAt).toBe((after.issue.resolvedAt ?? 0) + 1);

	for (const seq of ["invalid", "-1", "0.5", "0x0", "0e0"]) {
		const response = await reader.chunk[":seq"].$get({
			param: { ...param, seq },
		});
		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({
			error: { code: "invalid_input" },
		});
	}

	const rejected = await session.chunk.$post({
		param,
		header: { authorization: "Bearer invalid" },
		json: { ...chunk, seq: 1 },
	});
	expect(rejected.status).toBe(401);
	const chunks = await jsonOrThrow(await reader.chunks.$get({ param }));
	expect(chunks.chunks.map(({ seq }) => seq)).toEqual([0]);
});

test("overflow stops recording while keeping the telemetry session active", async ({
	page,
}) => {
	await fillViewerLogin(page);
	const blocked = waitForBlockedPost(page);
	const uploaded = page.waitForResponse(
		(response) =>
			new URL(response.url()).pathname.endsWith("/chunk") &&
			response.request().method() === "POST"
	);
	await page.getByRole("button", { name: "Sign in", exact: true }).click();
	expect((await uploaded).ok()).toBe(true);
	await page.evaluate((size) => {
		const node = document.createElement("div");
		node.hidden = true;
		node.textContent = "界".repeat(size);
		document.body.insertAdjacentElement("beforeend", node);
	}, REPLAY_CHUNK_TARGET_BYTES);
	await verifyBlockedReasonAndActiveSession(
		page,
		blocked,
		"replay_payload_limit"
	);
});

test("blocked import stops recording while keeping the telemetry session active", async ({
	page,
}) => {
	await page.route("**/replay.*.js", (route) =>
		route.abort("blockedbyclient")
	);
	await fillViewerLogin(page);
	const blocked = waitForBlockedPost(page);
	await page.getByRole("button", { name: "Sign in", exact: true }).click();
	await verifyBlockedReasonAndActiveSession(
		page,
		blocked,
		"rrweb_blocked_by_client"
	);
	await verifyTelemetryAndSignOut(page);
});

test("lost acknowledgement stops recording while keeping the telemetry session active", async ({
	page,
}) => {
	const committedOk: Array<boolean> = [];
	await page.route("**/api/turret/replay-session/*/chunk", async (route) => {
		const committed = await route.fetch();
		committedOk.push(committed.ok());
		await route.abort("failed");
	});
	await fillViewerLogin(page);
	const blocked = waitForBlockedPost(page);
	await page.getByRole("button", { name: "Sign in", exact: true }).click();
	await verifyBlockedReasonAndActiveSession(
		page,
		blocked,
		"replay_upload_failed"
	);
	expect(committedOk.length).toBeGreaterThan(0);
	expect(committedOk.every(Boolean)).toBe(true);
	await verifyTelemetryAndSignOut(page);
});

for (const failure of [
	"recorder initialization",
	"plugin initialization",
] as const) {
	test(`${failure} stops recording while keeping the telemetry session active`, async ({
		page,
	}) => {
		await page.route("**/replay.*.js", (route) =>
			route.fulfill({
				contentType: "text/javascript",
				body: failingReplayModule(failure),
			})
		);
		const chunks: Array<string> = [];
		page.on("request", (request) => {
			if (new URL(request.url()).pathname.endsWith("/chunk")) {
				chunks.push(request.url());
			}
		});
		await fillViewerLogin(page);
		const blocked = waitForBlockedPost(page);
		await page
			.getByRole("button", { name: "Sign in", exact: true })
			.click();
		await verifyBlockedReasonAndActiveSession(
			page,
			blocked,
			"rrweb_initialization_failed"
		);
		expect(chunks).toEqual([]);
	});
}

test("serialization stops recording while keeping the telemetry session active", async ({
	page,
}) => {
	await page.route("**/replay.*.js", (route) =>
		route.fulfill({
			contentType: "text/javascript",
			body: failingReplayModule("serialization"),
		})
	);
	const chunks: Array<string> = [];
	page.on("request", (request) => {
		if (new URL(request.url()).pathname.endsWith("/chunk")) {
			chunks.push(request.url());
		}
	});
	await fillViewerLogin(page);
	const blocked = waitForBlockedPost(page);
	await page.getByRole("button", { name: "Sign in", exact: true }).click();
	await verifyBlockedReasonAndActiveSession(
		page,
		blocked,
		"replay_serialization_failed"
	);
	await expect(page.locator("body")).toHaveAttribute(
		"data-recorder-stopped",
		"true"
	);
	expect(chunks).toEqual([]);
});

test("an unauthorized upload ends the session instead of retaining telemetry credentials", async ({
	page,
}) => {
	await page.clock.install();
	await page.route("**/api/turret/replay-session/*/chunk", (route) =>
		route.fulfill({ status: 401, json: { error: "Unauthorized" } })
	);
	const blocked: Array<string> = [];
	page.on("request", (request) => {
		if (new URL(request.url()).pathname.endsWith("/blocked")) {
			blocked.push(request.url());
		}
	});
	await fillViewerLogin(page);
	await page.getByRole("button", { name: "Sign in", exact: true }).click();
	await expect(
		page.getByText("Turret session: active", { exact: false })
	).toBeVisible();
	const rejected = page.waitForResponse((response) =>
		new URL(response.url()).pathname.endsWith("/chunk")
	);
	await page.clock.runFor(2500);
	expect((await rejected).status()).toBe(401);
	await expect(
		page.getByText("Turret session: inactive", { exact: false })
	).toBeVisible();
	await expect(
		page.getByRole("button", { name: "Report UI error", exact: true })
	).toBeDisabled();
	await page.getByRole("button", { name: "Feedback", exact: true }).click();
	await expect(
		page.getByRole("button", { name: "Send", exact: true })
	).toBeDisabled();
	expect(blocked).toEqual([]);
});

test("the server-issued deadline ends capture and disables session-linked telemetry", async ({
	page,
}) => {
	await page.clock.install();
	await fillViewerLogin(page);
	const initialized = page.waitForResponse(
		(response) =>
			new URL(response.url()).pathname ===
			"/api/turret/replay-session/init"
	);
	await page.getByRole("button", { name: "Sign in", exact: true }).click();
	const lease = await (await initialized).json();
	await expect(
		page.getByText("Turret session: active", { exact: false })
	).toBeVisible();
	await page.waitForResponse((response) =>
		new URL(response.url()).pathname.endsWith("/chunk")
	);
	const writes: Array<string> = [];
	page.on("request", (request) => {
		if (
			request.method() === "POST" &&
			new URL(request.url()).pathname.startsWith("/api/turret/")
		) {
			writes.push(request.url());
		}
	});
	const now = await page.evaluate(() => Date.now());
	await page.clock.fastForward(
		Math.max(1, lease.upload_expires_at - now + 1)
	);
	await expect(
		page.getByText("Turret session: inactive", { exact: false })
	).toBeVisible();
	await expect(
		page.getByRole("button", { name: "Report UI error", exact: true })
	).toBeDisabled();
	await page.getByRole("button", { name: "Feedback", exact: true }).click();
	await expect(
		page.getByText("A Turret session is not active.", { exact: false })
	).toBeVisible();
	await expect(
		page.getByRole("button", { name: "Send", exact: true })
	).toBeDisabled();
	await page.keyboard.press("Escape");
	await page
		.getByRole("button", { name: "Clicked 0 times", exact: true })
		.click();
	await page.clock.runFor(5000);
	expect(writes).toEqual([]);
});
