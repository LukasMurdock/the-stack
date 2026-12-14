import { expect, test } from "@playwright/test";
import { turretComplianceSchema } from "../../src/contracts/turret-policy";
import {
	turretWorkflowLabels,
	turretWorkflowSchema,
} from "../../src/contracts/turret-outcomes";

test("an issue investigation opens a recorded failure at its moment and keeps the position in the URL", async ({
	page,
	context,
}) => {
	await context.grantPermissions(["clipboard-read", "clipboard-write"]);
	await page.goto("/app/login");
	await page.getByLabel("Email", { exact: true }).fill("admin@example.test");
	await page
		.getByLabel("Password", { exact: true })
		.fill("Browser-test-password-123!");
	const uploaded = page.waitForResponse(
		(response) =>
			new URL(response.url()).pathname.endsWith("/chunk") &&
			response.request().method() === "POST"
	);
	await page.getByRole("button", { name: "Sign in", exact: true }).click();
	expect((await uploaded).ok()).toBe(true);
	await page.getByRole("link", { name: "Home", exact: true }).click();
	// A retry must not inherit the issue's owner, notes or links. A short
	// suffix survives fingerprint normalization and fits D1's search limit.
	const message = `Intentional UI test error ${crypto.randomUUID().slice(0, 8)}`;
	// Two occurrences give the investigation another one to step to.
	for (let attempt = 0; attempt < 2; attempt++) {
		const reported = page.waitForResponse(
			(response) =>
				new URL(response.url()).pathname.endsWith("/error") &&
				response.request().method() === "POST"
		);
		await page.evaluate((message) => {
			setTimeout(() => {
				throw new Error(message);
			});
		}, message);
		expect((await reported).ok()).toBe(true);
	}

	await page.goto(
		`/app/ts_admin/turret/issues?q=${encodeURIComponent(message)}`
	);
	await page.getByRole("cell").filter({ hasText: message }).click();
	await expect(
		page.getByText("Representative occurrence", { exact: true })
	).toBeVisible();
	await expect(
		page.getByText("Positioned 5s before the occurrence", { exact: false })
	).toBeVisible({ timeout: 15_000 });
	await expect(
		page.getByText("This occurrence", { exact: true })
	).toBeVisible();

	const timeline = page.locator("ol").filter({ hasText: "This occurrence" });
	await timeline
		.getByRole("button", { name: "Jump", exact: true })
		.first()
		.click();
	await expect(page).toHaveURL(/[?&]t=\d+/);
	await page
		.getByRole("button", { name: "Investigate", exact: true })
		.first()
		.click();
	await expect(page).toHaveURL(/[?&]event=/);
	// A newly selected occurrence starts from its own moment.
	await expect(page).not.toHaveURL(/[?&]t=/);
	await expect(
		page.getByText("Selected occurrence", { exact: true })
	).toBeVisible();

	// Track the fix: an owner, a note, and the pull request, attributed.
	await page
		.getByRole("button", { name: "Assign to me", exact: true })
		.click();
	await expect(
		page.getByRole("button", { name: "Assign to me", exact: true })
	).toHaveCount(0);
	await page
		.getByLabel("Investigation note", { exact: true })
		.fill("Reproduced from the replay.");
	await page.getByRole("button", { name: "Add note", exact: true }).click();
	await page
		.getByLabel("Ticket or pull request URL", { exact: true })
		.fill("https://github.com/acme/app/pull/42");
	await page.getByRole("button", { name: "Add link", exact: true }).click();
	await expect(page.getByRole("link", { name: "acme/app#42" })).toBeVisible();
	await expect(
		page
			.getByRole("paragraph")
			.filter({ hasText: "Reproduced from the replay." })
	).toBeVisible();
	await expect(
		page.getByLabel("Investigation note", { exact: true })
	).toHaveValue("");
	await expect(
		page.getByText("linked acme/app#42", { exact: false })
	).toBeVisible();
	await expect(
		page.getByText("assigned it to", { exact: false })
	).toBeVisible();

	// Hand the investigation to a ticket or coding agent.
	await page
		.getByRole("button", { name: "Copy for coding agent", exact: true })
		.click();
	await expect(
		page.getByText("Copied the investigation as Markdown.")
	).toBeVisible();
	const markdown = await page.evaluate(() => navigator.clipboard.readText());
	expect(markdown).toContain("# Intentional UI test error");
	expect(markdown).toContain("## Focused evidence");
	expect(markdown).toContain("Reproduced from the replay.");
	expect(markdown).toContain("https://github.com/acme/app/pull/42");
	expect(markdown).not.toContain("admin@example.test");
});

test("a feedback report promoted to an issue opens its replay and stays linked", async ({
	page,
}) => {
	await page.goto("/app/login");
	await page.getByLabel("Email", { exact: true }).fill("admin@example.test");
	await page
		.getByLabel("Password", { exact: true })
		.fill("Browser-test-password-123!");
	const uploaded = page.waitForResponse(
		(response) =>
			new URL(response.url()).pathname.endsWith("/chunk") &&
			response.request().method() === "POST"
	);
	await page.getByRole("button", { name: "Sign in", exact: true }).click();
	expect((await uploaded).ok()).toBe(true);
	await page.getByRole("link", { name: "Home", exact: true }).click();
	const message = `Checkout ignores my click ${crypto.randomUUID()}`;
	await page.getByRole("button", { name: "Feedback", exact: true }).click();
	await page
		.getByPlaceholder("What happened? What did you expect?")
		.fill(message);
	const sent = page.waitForResponse(
		(response) =>
			new URL(response.url()).pathname.endsWith("/feedback") &&
			response.request().method() === "POST"
	);
	await page.getByRole("button", { name: "Send", exact: true }).click();
	expect((await sent).ok()).toBe(true);

	// The inbox stays open when the issue is made, with a link to it.
	await page.goto("/app/ts_admin/turret/feedback");
	await page.getByRole("link", { name: new RegExp(message) }).click();
	await page.getByRole("button", { name: /^Create issue/ }).click();
	await page.getByRole("link", { name: "View issue", exact: true }).click();
	await expect(page).toHaveURL(/\/issues\/report%3A|\/issues\/report:/);
	await expect(
		page.getByText("Selected report", { exact: true })
	).toBeVisible();
	await expect(
		page.getByText("Positioned 5s before the report", { exact: false })
	).toBeVisible({ timeout: 15_000 });
	await expect(page.getByText("This report", { exact: true })).toBeVisible();
	await expect(
		page.getByRole("row", { name: new RegExp(message) })
	).toContainText("Investigating");

	// Linking triages the report, so it leaves the default open view.
	await page.goto("/app/ts_admin/turret/feedback");
	await expect(
		page.getByRole("link", { name: new RegExp(message) })
	).toHaveCount(0);
	await page.getByRole("link", { name: /^Triaged/ }).click();
	await page.getByRole("link", { name: new RegExp(message) }).click();
	await expect(
		page
			.getByRole("article")
			.getByRole("link", { name: "View issue", exact: true })
	).toBeVisible();
});

test("outcomes list every instrumented workflow with the default selected", async ({
	page,
}) => {
	await page.goto("/app/ts_admin/turret/outcomes");
	await page.getByLabel("Email", { exact: true }).fill("admin@example.test");
	await page
		.getByLabel("Password", { exact: true })
		.fill("Browser-test-password-123!");
	await page.getByRole("button", { name: "Sign in", exact: true }).click();
	// Read from the contract, so the list holds with or without the example.
	for (const workflow of turretWorkflowSchema.options) {
		await expect(
			page.getByRole("cell", {
				name: new RegExp(turretWorkflowLabels[workflow]),
			})
		).toBeVisible();
	}
	await expect(
		page.getByText("Accept an invitation attempts", { exact: true })
	).toBeVisible();
});

test("login returns to its destination and Turret links use destination search defaults", async ({
	page,
}) => {
	await page.goto("/app/ts_admin/turret/settings");
	await expect(page).toHaveURL(/\/app\/login/);
	await page.getByLabel("Email", { exact: true }).fill("admin@example.test");
	await page
		.getByLabel("Password", { exact: true })
		.fill("Browser-test-password-123!");
	await page.getByRole("button", { name: "Sign in", exact: true }).click();
	await expect(
		page.getByRole("heading", { name: "Turret settings", exact: true })
	).toBeVisible();
	const replay = page.waitForResponse(
		(response) =>
			new URL(response.url()).pathname ===
			"/api/internal/turret/replay-sessions"
	);
	await page
		.getByRole("button", { name: "Replay sessions", exact: true })
		.click();
	const replayResponse = await replay;
	expect(replayResponse.ok()).toBe(true);
	const replayQuery = new URL(replayResponse.url()).searchParams;
	expect(
		Number(replayQuery.get("to")) - Number(replayQuery.get("from"))
	).toBe(60 * 60_000);
	expect(replayQuery.get("limit")).toBe("50");
	const filtered = page.waitForResponse((response) => {
		const url = new URL(response.url());
		return (
			url.pathname === "/api/internal/turret/replay-sessions" &&
			Number(url.searchParams.get("to")) -
				Number(url.searchParams.get("from")) ===
				15 * 60_000
		);
	});
	await page.getByRole("button", { name: "Last 15m", exact: true }).click();
	expect((await filtered).ok()).toBe(true);
	const issues = page.waitForResponse(
		(response) =>
			new URL(response.url()).pathname === "/api/internal/turret/issues"
	);
	await page.getByRole("button", { name: "Issues", exact: true }).click();
	const issuesResponse = await issues;
	expect(issuesResponse.ok()).toBe(true);
	const issueQuery = new URL(issuesResponse.url()).searchParams;
	expect(issueQuery.get("status")).toBe("open");
	expect(Number(issueQuery.get("to")) - Number(issueQuery.get("from"))).toBe(
		24 * 60 * 60_000
	);
	await expect(
		page.getByRole("button", { name: "Last 30d", exact: true })
	).toBeVisible();
});

test("each editable policy field drives saving without overwriting other settings", async ({
	page,
}) => {
	await page.goto("/app/login");
	await page.getByLabel("Email", { exact: true }).fill("admin@example.test");
	await page
		.getByLabel("Password", { exact: true })
		.fill("Browser-test-password-123!");
	await page.getByRole("button", { name: "Sign in", exact: true }).click();
	await expect(page).not.toHaveURL(/\/app\/login/);
	const endpoint = "/api/internal/turret/compliance";
	const originalResponse = await page.request.get(endpoint);
	expect(originalResponse.ok()).toBe(true);
	const original = turretComplianceSchema.parse(
		(await originalResponse.json()).policy
	);
	const untouched = {
		level: ["error"] as const,
		lengthThreshold: 17,
		stringifyOptions: {
			stringLengthLimit: 123,
			numOfKeysLimit: 9,
			depthOfLimit: 3,
		},
	};
	try {
		const seeded = await page.request.put(endpoint, {
			data: { console: untouched },
		});
		expect(seeded.ok()).toBe(true);
		await page.goto("/app/ts_admin/turret/settings");
		const retention = page.getByLabel("Retention days", { exact: true });
		const mask = page.getByRole("switch", {
			name: "Mask all inputs",
			exact: true,
		});
		const consoleCapture = page.getByRole("switch", {
			name: "Console capture",
			exact: true,
		});
		const save = page.getByRole("button", {
			name: "Save policy",
			exact: true,
		});
		await expect(retention).toHaveValue(String(original.retentionDays));
		await expect(save).toBeDisabled();
		let expected = {
			retentionDays: original.retentionDays,
			rrweb: { maskAllInputs: original.rrweb.maskAllInputs },
			console: { enabled: original.console.enabled },
		};
		const edits = [
			async () =>
				retention.fill(
					String(
						original.retentionDays === 365
							? 364
							: original.retentionDays + 1
					)
				),
			async () => mask.click(),
			async () => consoleCapture.click(),
		];
		for (const edit of edits) {
			await edit();
			await expect(save).toBeEnabled();
			expected = {
				retentionDays: Number(await retention.inputValue()),
				rrweb: { maskAllInputs: await mask.isChecked() },
				console: { enabled: await consoleCapture.isChecked() },
			};
			const written = page.waitForResponse(
				(response) =>
					new URL(response.url()).pathname === endpoint &&
					response.request().method() === "PUT"
			);
			await save.click();
			const response = await written;
			expect(response.ok()).toBe(true);
			expect(response.request().postDataJSON()).toEqual(expected);
			await expect(save).toBeDisabled();
			const policy = turretComplianceSchema.parse(
				(await response.json()).policy
			);
			expect(policy.console).toMatchObject(untouched);
		}
		await page.reload();
		await expect(retention).toHaveValue(String(expected.retentionDays));
		await expect(mask).toBeChecked({
			checked: expected.rrweb.maskAllInputs,
		});
		await expect(consoleCapture).toBeChecked({
			checked: expected.console.enabled,
		});
		await expect(save).toBeDisabled();
	} finally {
		const { version: _version, ...restore } = original;
		const restored = await page.request.put(endpoint, { data: restore });
		expect(restored.ok()).toBe(true);
	}
});
