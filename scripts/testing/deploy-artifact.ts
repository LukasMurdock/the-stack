// `pnpm check:deploy` builds the Worker `void deploy --platform cloudflare`
// would publish, offline: no credentials, no account and no network. It runs
// the app's build the way Void's buildCloudflareWorker does, then repeats
// prepareCloudflareFrameworkArtifact (the cron/readiness wrapper and deploy
// config, which Void does not export) and prepareCfFrameworkBuildOutput (the
// re-bundle Void hands to Cloudflare) through Void's own internals, loaded by
// name in scripts/lib/void-cloudflare.ts. It then checks the result: the main
// module exists, every relative import resolves inside the bundle, and the
// bindings and cron schedules are the ones the config declares.
//
// It assumes a first deploy (no existing Worker whose bindings Void would
// preserve) and skips what needs an account: the store's secrets and Void's
// email setup. It refuses plain Worker secrets (scripts/lib/secrets-store.ts)
// and a config that leaves routes, workers_dev or preview_urls to Void's
// inheritance (scripts/lib/worker-traffic.ts).
// Afterwards the generated config and the deploy pointer are restored, so only
// dist/ shows that it ran.

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import {
	CommandError,
	isEntryPoint,
	parseCommandLine,
	runCli,
	UsageError,
} from "../lib/cli.ts";
import type { Command } from "../lib/cli.ts";
import { secretsConfigProblems } from "../lib/secrets-store.ts";
import { loadVoidDeployInternals } from "../lib/void-cloudflare.ts";
import type { VoidDeployInternals } from "../lib/void-cloudflare.ts";
import { buildOutputDrift, readVoidLock } from "../lib/void-lock.ts";
import { trafficConfigProblems } from "../lib/worker-traffic.ts";
import {
	configSchema,
	cronBundleHint,
	expectedFromConfig,
	readArtifact,
	storeBindings,
	verifyArtifact,
} from "./deploy-artifact-verify.ts";
import type { Artifact } from "./deploy-artifact-verify.ts";

export {
	ARTIFACT_MODULES_MAX,
	cronBundleHint,
	expectedFromConfig,
	MODULE_BYTES_MAX,
	relativeImports,
	UNCHECKED_BINDING_FIELDS,
	verifyArtifact,
} from "./deploy-artifact-verify.ts";
export type {
	Artifact,
	ArtifactModule,
	ExpectedArtifact,
} from "./deploy-artifact-verify.ts";

// A cold production build on a loaded machine.
export const DEPLOY_BUILD_TIMEOUT_MS = 20 * 60_000;
// Void's markers for its own deploy build (env-BJjULvL0, version-metadata).
const DEPLOY_BUILD_ENV = "VOID_CLOUDFLARE_DEPLOY_BUILD";
const PRESERVE_BINDINGS_ENV = "VOID_CLOUDFLARE_PRESERVE_BINDINGS";
// The Cloudflare Vite plugin's deploy redirect (Void's deployPointerPath).
const DEPLOY_POINTER = path.join(".wrangler", "deploy", "config.json");

export const DEPLOY_ARTIFACT_USAGE = `Usage: pnpm check:deploy

Builds the Worker \`void deploy --platform cloudflare\` would publish, without
credentials or network, and checks it: main module present, every relative
import resolvable, bindings and cron schedules as configured. Runs the app's
deploy build (void.config.ts inference.build) first; leaves the result in dist/.

  -h, --help  Show this help.`;

export type DeployArtifactOptions = Readonly<Record<string, never>>;

export function parseDeployArtifactOptions(
	argv: ReadonlyArray<string>
): Command<DeployArtifactOptions> {
	const { values, positionals } = parseCommandLine(argv, {
		help: { type: "boolean", short: "h" },
	});
	if (values.help === true) {
		return { kind: "help" };
	}
	if (positionals.length > 0) {
		throw new UsageError(`Unexpected argument: ${positionals.join(" ")}.`);
	}
	return { kind: "run", options: {} };
}

// --- Configuration -----------------------------------------------------------

const voidConfigSchema = z.looseObject({
	inference: z
		.looseObject({ build: z.string().min(1).optional() })
		.optional(),
	worker: z
		.looseObject({ compatibility_date: z.string().optional() })
		.optional(),
	routing: z
		.looseObject({ revalidateQueryAllowlist: z.unknown().optional() })
		.optional(),
});
type VoidConfig = z.infer<typeof voidConfigSchema>;

const frameworkSchema = z.looseObject({ name: z.string().min(1) });
const presetSchema = z.looseObject({
	cloudflareArtifact: z.string(),
	cloudflareCompatibilityFlags: z.array(z.string()).optional(),
	buildCommand: z.string(),
	workerDir: z.string().min(1),
	workerMain: z.string().min(1),
	assetsDir: z.string().min(1),
});
type Preset = z.infer<typeof presetSchema>;

const analysisSchema = z.looseObject({
	jobs: z.array(z.looseObject({ crons: z.array(z.string()) })),
	queues: z.array(z.unknown()),
	dialect: z.string(),
	bindings: z.looseObject({ needsAI: z.boolean() }),
});

function frameworkPreset(sdk: VoidDeployInternals, root: string): Preset {
	const detected = sdk.detectFramework(root);
	if (detected === null || detected === undefined) {
		throw new CommandError("Void detects no framework in this project.");
	}
	const { name } = frameworkSchema.parse(detected);
	const presets = z
		.record(z.string(), z.unknown())
		.parse(sdk.frameworkPresets);
	const preset = presetSchema.parse(presets[name]);
	if (preset.cloudflareArtifact !== "worker-output") {
		throw new CommandError(
			`Void deploys ${name} as "${preset.cloudflareArtifact}"; pnpm check:deploy covers "worker-output" frameworks (Astro).`
		);
	}
	return preset;
}

// --- The deploy steps -------------------------------------------------------

function runDeployBuild(
	sdk: VoidDeployInternals,
	root: string,
	command: string
): void {
	const env: NodeJS.ProcessEnv = { ...process.env };
	sdk.scrubWranglerAuthCredentials(env);
	delete env[PRESERVE_BINDINGS_ENV];
	env[DEPLOY_BUILD_ENV] = "1";
	env.NODE_ENV = "production";
	process.stdout.write(`-> ${command} (as void deploy builds it)\n`);
	const result = spawnSync(command, {
		cwd: root,
		env,
		shell: true,
		stdio: "inherit",
		timeout: DEPLOY_BUILD_TIMEOUT_MS,
	});
	if (result.error !== undefined) {
		throw new CommandError(
			`The deploy build did not run: ${result.error.message}`,
			{
				cause: result.error,
			}
		);
	}
	if (result.status !== 0) {
		throw new CommandError(
			`The deploy build (${command}) failed (exit ${result.status ?? result.signal}).`
		);
	}
}

type ArtifactInput = {
	readonly root: string;
	readonly configPath: string;
	readonly voidConfig: VoidConfig;
	readonly preset: Preset;
};

// Void's prepareCloudflareFrameworkArtifact for a first deploy, step by step.
async function prepareFrameworkArtifact(
	sdk: VoidDeployInternals,
	input: ArtifactInput
): Promise<void> {
	const { root, configPath, voidConfig, preset } = input;
	const workerMain = path.join(root, preset.workerDir, preset.workerMain);
	const assetsDirectory = path.join(root, preset.assetsDir);
	if (!existsSync(workerMain)) {
		throw new CommandError(`The build did not emit ${workerMain}.`);
	}
	if (!existsSync(assetsDirectory)) {
		throw new CommandError(`The build did not emit ${assetsDirectory}.`);
	}
	const analysis = analysisSchema.parse(
		sdk.analyzeApplicationSync(root, {
			config: sdk.readConfig(root),
			environment: "prod",
		})
	);
	if (analysis.bindings.needsAI) {
		throw new CommandError(
			"The app uses Workers AI, which pnpm check:deploy does not configure yet."
		);
	}
	const revalidate = sdk.collectRevalidate(sdk.readConfig(root), null);
	const rootConfig = sdk.parseRootWranglerConfig(configPath);
	const versionMetadataBinding = sdk.selectNativeVersionMetadataBinding(
		rootConfig,
		{ nativeBuild: true, preserveBindings: false }
	);
	await sdk.generateDeployWrapperIfNeeded(
		root,
		path.join(root, preset.workerDir),
		preset.workerMain,
		{
			crons: analysis.jobs,
			queues: analysis.queues,
			hasMigrations: false,
			migrationDialect: analysis.dialect,
			readiness: true,
			versionMetadataBinding,
			...(sdk.hasRevalidate(revalidate) === true && {
				isr: {
					revalidate,
					queryAllowlist:
						voidConfig.routing?.revalidateQueryAllowlist,
				},
			}),
		}
	);
	const config = configSchema.parse(rootConfig);
	sdk.writeCloudflareFrameworkDeployConfig({
		configPath,
		deployPointerPath: path.join(root, DEPLOY_POINTER),
		name: config.name,
		accountId: config.account_id,
		main: path.relative(path.dirname(configPath), workerMain),
		assetsDirectory: path.relative(
			path.dirname(configPath),
			assetsDirectory
		),
		compatibilityDate:
			voidConfig.worker?.compatibility_date ?? config.compatibility_date,
		compatibilityFlags:
			analysis.dialect === "sqlite"
				? preset.cloudflareCompatibilityFlags
				: [
						...(preset.cloudflareCompatibilityFlags ?? []),
						"nodejs_compat",
					],
		crons: [...new Set(analysis.jobs.flatMap((job) => job.crons))],
		requiredSecrets: [],
		versionMetadataBinding,
	});
}

// --- Orchestration -----------------------------------------------------------

const anyFunctionSchema = z.function();
const preparedSchema = z.object({
	directory: z.string(),
	dispose: z.custom<() => Promise<void>>(
		(value) => anyFunctionSchema.safeParse(value).success
	),
});

function assertLockNormalized(root: string): void {
	const lock = readVoidLock(root);
	if (lock === null) {
		return;
	}
	const drift = buildOutputDrift(lock);
	if (drift.length > 0) {
		throw new CommandError(
			`void.lock.json records the last build's output for ${drift.join(", ")}, so the next build would use it as its source. pnpm run deploy restores the authored values (scripts/lib/void-lock.ts normalizeVoidLock); commit the normalized lock.`
		);
	}
}

async function buildArtifact(
	sdk: VoidDeployInternals,
	input: ArtifactInput
): Promise<Artifact> {
	await prepareFrameworkArtifact(sdk, input);
	const config = configSchema.parse(
		sdk.parseRootWranglerConfig(input.configPath)
	);
	let output: unknown;
	try {
		output = await sdk.prepareCfFrameworkBuildOutput({
			projectRoot: input.root,
			configPath: input.configPath,
			accountId: config.account_id,
		});
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		throw new CommandError(
			`Void could not re-bundle the Worker for Cloudflare (prepareCfFrameworkBuildOutput):\n${message}${cronBundleHint(message)}`,
			{ cause: error }
		);
	}
	if (output === null) {
		throw new CommandError(
			"Void could not prepare the built Worker for deployment (prepareCfFrameworkBuildOutput returned nothing)."
		);
	}
	const prepared = preparedSchema.parse(output);
	try {
		const built = await sdk.readBuildOutput(prepared.directory);
		return readArtifact(built, sdk.getWorkerBundleDir(prepared.directory));
	} finally {
		await prepared.dispose();
	}
}

// Leaves the pointer the build wrote and the generated config Void would
// materialize, as after a plain build.
async function withRestoredState<T>(
	sdk: VoidDeployInternals,
	root: string,
	run: () => Promise<T>
): Promise<T> {
	const pointer = path.join(root, DEPLOY_POINTER);
	const saved = existsSync(pointer) ? readFileSync(pointer, "utf8") : null;
	try {
		return await run();
	} finally {
		if (saved === null) {
			rmSync(pointer, { force: true });
		} else {
			writeFileSync(pointer, saved);
		}
		sdk.materializeCloudflareConfig(root);
	}
}

export async function checkDeployArtifact(
	_options: DeployArtifactOptions
): Promise<void> {
	const root = process.cwd();
	const sdk = await loadVoidDeployInternals();
	assertLockNormalized(root);
	const voidConfig = voidConfigSchema.parse(sdk.readConfig(root));
	const configPath = sdk.materializeCloudflareConfig(root);
	const rootConfig = sdk.parseRootWranglerConfig(configPath);
	// Before the build: a config with plain secrets is refused in seconds.
	const secretProblems = secretsConfigProblems(rootConfig, root);
	if (secretProblems.length > 0) {
		throw new CommandError(
			`The production config would deploy plain Worker secrets:\n${secretProblems.map((problem) => `  - ${problem}`).join("\n")}`
		);
	}
	const [trafficProblem] = trafficConfigProblems(rootConfig);
	if (trafficProblem !== undefined) {
		throw new CommandError(trafficProblem);
	}
	const preset = frameworkPreset(sdk, root);
	const expected = expectedFromConfig(rootConfig);
	rmSync(path.join(root, DEPLOY_POINTER), { force: true });
	runDeployBuild(
		sdk,
		root,
		voidConfig.inference?.build ?? preset.buildCommand
	);
	process.stdout.write("-> preparing the Worker as void deploy does\n");
	const artifact = await withRestoredState(sdk, root, () =>
		buildArtifact(sdk, { root, configPath, voidConfig, preset })
	);
	const problems = verifyArtifact(artifact, expected);
	if (problems.length > 0) {
		throw new CommandError(
			`The deploy artifact would not deploy as configured:\n${problems.map((problem) => `  - ${problem}`).join("\n")}`
		);
	}
	process.stdout.write(
		`Deploy artifact OK (Void ${sdk.version}): main module ${artifact.mainModule}, ${artifact.modules.size} modules, ${artifact.bindings.size} bindings, crons [${artifact.schedules.join(", ")}], Secrets Store bindings [${storeBindings(artifact).join(", ")}], no plain secrets.\n`
	);
}

if (isEntryPoint(import.meta.url)) {
	await runCli({
		usage: DEPLOY_ARTIFACT_USAGE,
		parse: () => parseDeployArtifactOptions(process.argv.slice(2)),
		run: checkDeployArtifact,
	});
}
