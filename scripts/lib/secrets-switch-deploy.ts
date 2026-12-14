import path from "node:path";
import { CommandError } from "./cli.ts";
import {
	mustStream,
	probeOrThrow,
	say,
	servingVersion,
	step,
	stream,
	versionBindings,
	waitUntilReady,
	waitUntilServing,
	wrangler,
} from "./secrets-switch-runtime.ts";
import type { SwitchApp } from "./secrets-switch-runtime.ts";
import {
	deletionPayload,
	isBindingNameConflict,
	plainSecretNames,
	readinessProblem,
	storeBindingsVerdict,
	turretProblem,
	uploadedPreviewUrl,
	uploadedVersionId,
} from "./secrets-switch.ts";

export const BUILT_CONFIG = path.join("dist", "server", "wrangler.json");
export const BRIDGE_CONFIG = path.join(
	"dist",
	"server",
	"wrangler.bridge.json"
);
const SWITCH_MESSAGE = "Switch secrets to Secrets Store";

// Uploads the Store-based build without traffic. Returns its version when
// it binds every secret from the Store and is ready on its preview URL;
// null when Cloudflare refused the same-name Store bindings.
export async function uploadStoreVersion(
	app: SwitchApp
): Promise<string | null> {
	step("1. Uploading the Store-based version (no traffic)");
	const upload = await stream(
		"pnpm",
		wrangler(
			"versions",
			"upload",
			"--config",
			BUILT_CONFIG,
			"--message",
			SWITCH_MESSAGE
		)
	);
	if (upload.status !== 0) {
		if (!isBindingNameConflict(upload.output)) {
			throw new CommandError(
				"The upload failed for a reason other than a binding name conflict; production is unchanged. Fix the cause and rerun."
			);
		}
		say(
			"  Cloudflare refused Store bindings named like the live plain secrets."
		);
		return null;
	}
	const versionId = uploadedVersionId(upload.output);
	if (versionId === null) {
		throw new CommandError(
			"Wrangler uploaded a version but printed no Version ID; production is unchanged. Inspect `pnpm exec wrangler versions list` and rerun."
		);
	}
	const verdict = storeBindingsVerdict(
		app.entries,
		versionBindings(app, versionId)
	);
	if (verdict.kind !== "store") {
		say(
			`  Version ${versionId} does not bind every secret from the Store (${verdict.problems.join("; ")}); it takes no traffic.`
		);
		return null;
	}
	const preview = uploadedPreviewUrl(upload.output);
	if (preview === null) {
		throw new CommandError(
			`Version ${versionId} has no preview URL (preview_urls is off), so it cannot be checked before taking traffic; production is unchanged. Turn preview_urls on in config/cloudflare.mjs, or check and deploy it yourself: pnpm exec wrangler versions deploy ${versionId}@100% --name ${app.worker}`
		);
	}
	await waitUntilReady(preview);
	return versionId;
}

export async function deployVersion(
	app: SwitchApp,
	versionId: string
): Promise<void> {
	step(`2. Deploying ${versionId} at 100%`);
	await mustStream(
		"pnpm",
		wrangler(
			"versions",
			"deploy",
			`${versionId}@100%`,
			"--name",
			app.worker,
			"--yes",
			"--message",
			SWITCH_MESSAGE,
			"--config",
			app.configPath
		)
	);
}

function bulkDelete(
	app: SwitchApp,
	names: ReadonlyArray<string>
): Promise<string> {
	return mustStream(
		"pnpm",
		wrangler(
			"secret",
			"bulk",
			"--name",
			app.worker,
			"--config",
			app.configPath
		),
		deletionPayload(names)
	);
}

// Only with --allow-auth-window: the bridge keeps the plain secrets, then
// they are deleted in one request and the Store-based Worker deployed at
// once. Between those two steps sign-in fails closed (requireSecret refuses
// to construct auth without BETTER_AUTH_SECRET); nothing falls back.
export async function fallback(
	app: SwitchApp,
	origin: string,
	previous: string | null,
	allowAuthWindow: boolean
): Promise<void> {
	if (!allowAuthWindow) {
		throw new CommandError(
			"Stopped before the fallback; production is unchanged (an uploaded version, if any, has no traffic). Rerun with --allow-auth-window to bridge, delete the plain secrets and deploy, accepting a short sign-in outage."
		);
	}
	step("2a. Deploying the bridge (same build, plain secrets kept)");
	await mustStream("pnpm", wrangler("deploy", "--config", BRIDGE_CONFIG));
	const bridge = servingVersion(app);
	if (bridge === null || bridge === previous) {
		throw new CommandError("The bridge did not take all traffic.");
	}
	await waitUntilServing(origin, bridge);
	await waitUntilReady(origin);
	const names = plainSecretNames(versionBindings(app, bridge));
	step(
		`2b. Deleting ${names.join(", ")} in one request; sign-in fails until 2c`
	);
	await bulkDelete(app, names);
	step("2c. Deploying the Store-based Worker");
	const deployed = await stream(
		"pnpm",
		wrangler("deploy", "--config", BUILT_CONFIG)
	);
	if (deployed.status !== 0) {
		throw new CommandError(
			`The Store-based deploy failed after the plain secrets were deleted: sign-in is down. Fix the cause and run \`pnpm exec wrangler deploy --config ${BUILT_CONFIG}\`, or restore sign-in on the bridge at once (docs/DEPLOYMENT_GUIDE.md, "Switching a Worker that already has plain secrets").`
		);
	}
}

export async function removeLeftoverPlain(app: SwitchApp): Promise<void> {
	const current = servingVersion(app);
	const left =
		current === null ? [] : plainSecretNames(versionBindings(app, current));
	if (left.length === 0) {
		return;
	}
	step(`3. Deleting plain secrets left on the Worker: ${left.join(", ")}`);
	await bulkDelete(app, left);
}

// Every check is anonymous: readiness lists required secrets that did not
// resolve, and Better Auth's get-session answers 200 (null session) only once
// auth is constructed, which requireSecret refuses without
// BETTER_AUTH_SECRET. Probes that need a signed-in user prove nothing here.
export async function verifySwitch(
	app: SwitchApp,
	origin: string,
	previous: string | null
): Promise<void> {
	step("Verifying production (anonymous probes)");
	const version = servingVersion(app);
	if (version === null || version === previous) {
		throw new CommandError("No new version serves all traffic.");
	}
	await waitUntilServing(origin, version);
	const bindings = versionBindings(app, version);
	const verdict = storeBindingsVerdict(app.entries, bindings);
	const plain = plainSecretNames(bindings);
	const [ready, session, health] = await Promise.all(
		["/api/readiness", "/api/auth/get-session", "/api/health"].map(
			(route) => probeOrThrow(`${origin}${route}`)
		)
	);
	if (ready === undefined || session === undefined || health === undefined) {
		throw new CommandError("A verification probe returned nothing.");
	}
	const problems = [
		...(verdict.kind === "store" ? [] : verdict.problems),
		...(plain.length > 0
			? [`plain secrets remain: ${plain.join(", ")}`]
			: []),
		readinessProblem(ready.status, ready.body),
		session.status === 200
			? null
			: `/api/auth/get-session answered ${session.status}: BETTER_AUTH_SECRET did not resolve`,
		app.entries.some((entry) => entry.binding === "TURRET_SIGNING_KEY")
			? turretProblem(health.body)
			: null,
	].filter((problem) => problem !== null);
	if (problems.length > 0) {
		throw new CommandError(
			`Production ${version} is not switched:\n  ${problems.join("\n  ")}`
		);
	}
	say(
		`\nSwitched: ${app.worker} ${version} reads every secret from Secrets Store and has no plain secrets; readiness 200, get-session 200.\nNext: sign in, then deploy through Void as usual (pnpm run deploy or pnpm ship).`
	);
}
