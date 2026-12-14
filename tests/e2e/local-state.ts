import { execFileSync } from "node:child_process";
import { z } from "zod";
import { e2ePaths } from "../../scripts/testing/e2e.ts";
import { EMAIL_LAST_SEND_KEY } from "../../src/contracts/email-send-outcome";
import type { EmailSendOutcome } from "../../src/contracts/email-send-outcome";

const d1OutputSchema = z
	.array(z.object({ results: z.array(z.object({ key: z.string() })) }))
	.length(1);
const RESET_TOKEN_KEY_PREFIX = "verification:reset-password:";

// Browser runs send no real email; the log-only transport writes the link to
// the server log. The same link is rebuilt from the reset token Better Auth
// stored in this run's local D1 (auth_storage, its secondary storage).
// userId comes from the server's create-user response (Better Auth's
// alphanumeric ids), so it is safe to inline into the SQL text.
export function readEmailedResetLink(userId: string, baseURL: string): string {
	const paths = e2ePaths(Number(process.env.STACK_E2E_PORT));
	const output = execFileSync(
		"pnpm",
		[
			"exec",
			"wrangler",
			"d1",
			"execute",
			"CORE_DB",
			"--local",
			"--json",
			"--config",
			paths.config,
			"--persist-to",
			paths.state,
			"--command",
			`select key from auth_storage where key like '${RESET_TOKEN_KEY_PREFIX}%' and json_extract(value, '$.value') = '${userId}'`,
		],
		{ encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }
	);
	const [result] = d1OutputSchema.parse(JSON.parse(output));
	if (result.results.length !== 1) {
		throw new Error(
			`Expected 1 reset token for ${userId}, found ${result.results.length}`
		);
	}
	const token = result.results[0].key.slice(RESET_TOKEN_KEY_PREFIX.length);
	const callback = encodeURIComponent(`${baseURL}/app/reset-password`);
	return `/api/auth/reset-password/${token}?callbackURL=${callback}`;
}

// Browser runs send no real email, so the failure is faked through the
// stored record in this run's local CORE_KV, as a provider failure leaves it.
export function storeLastEmailSend(outcome: EmailSendOutcome | null): void {
	const paths = e2ePaths(Number(process.env.STACK_E2E_PORT));
	const command =
		outcome === null
			? ["delete", EMAIL_LAST_SEND_KEY]
			: ["put", EMAIL_LAST_SEND_KEY, JSON.stringify(outcome)];
	execFileSync(
		"pnpm",
		[
			"exec",
			"wrangler",
			"kv",
			"key",
			...command,
			"--binding",
			"CORE_KV",
			"--local",
			"--config",
			paths.config,
			"--persist-to",
			paths.state,
		],
		{ stdio: "pipe" }
	);
}

// The same command a developer runs, against this run's local store.
export function enableE2eOrganizationFlag(
	flagKey: string,
	organizationId: string
): void {
	execFileSync(
		process.execPath,
		[
			"scripts/flags.ts",
			"on",
			flagKey,
			"--organization",
			organizationId,
			"--e2e",
		],
		{ env: process.env, stdio: "pipe" }
	);
}
