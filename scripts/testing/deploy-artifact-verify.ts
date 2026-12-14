import { readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { z } from "zod";
import { CommandError } from "../lib/cli.ts";
import { artifactSecretProblems } from "../lib/secrets-store.ts";
import type { VoidConfigObject } from "../lib/void-cloudflare.ts";

// The template's Worker bundles to about 40 modules.
export const ARTIFACT_MODULES_MAX = 2000;
export const MODULE_BYTES_MAX = 64 * 1_048_576;

// Wrangler fields whose entries are bindings: field -> [name key, type in the
// cf Build Output]. Anything in UNCHECKED_BINDING_FIELDS stops the check, so a
// new kind of binding is added here rather than silently ignored.
const BINDING_LISTS = {
	d1_databases: ["binding", "d1"],
	kv_namespaces: ["binding", "kv"],
	r2_buckets: ["binding", "r2"],
	analytics_engine_datasets: ["binding", "analytics-engine-dataset"],
	flagship: ["binding", "flagship"],
	send_email: ["name", "send-email"],
	secrets_store_secrets: ["binding", "secrets-store-secret"],
} as const;
const BINDING_OBJECTS = {
	assets: "assets",
	version_metadata: "version-metadata",
	analytics: "analytics",
	ai: "ai",
	images: "images",
	browser: "browser",
} as const;
export const UNCHECKED_BINDING_FIELDS = [
	"services",
	"queues",
	"durable_objects",
	"hyperdrive",
	"vectorize",
	"mtls_certificates",
	"dispatch_namespaces",
	"workflows",
	"pipelines",
	"ratelimits",
	"worker_loaders",
	"unsafe",
	"logfwdr",
	"vpc_services",
	"media",
	"ai_search",
] as const;

const bindingEntrySchema = z.record(z.string(), z.unknown());
type BindingEntry = z.infer<typeof bindingEntrySchema>;
const nonEmptyStringSchema = z.string().min(1);
const stringSchema = z.string();

export const configSchema = z.looseObject({
	name: z.string().min(1),
	account_id: z.string().optional(),
	compatibility_date: z.string().min(1),
	vars: z.record(z.string(), z.unknown()).optional(),
	triggers: z
		.object({ crons: z.array(z.string()) })
		.partial()
		.optional(),
});

export type ExpectedArtifact = {
	// Binding name -> its type in the cf Build Output.
	readonly bindings: ReadonlyMap<string, string>;
	readonly crons: ReadonlyArray<string>;
};

function bindingName(entry: BindingEntry, key: string, field: string): string {
	const name = nonEmptyStringSchema.safeParse(entry[key]);
	if (!name.success) {
		throw new CommandError(`${field} has an entry without a ${key}.`);
	}
	return name.data;
}

function addBinding(
	bindings: Map<string, string>,
	name: string,
	type: string
): void {
	if (bindings.has(name)) {
		throw new CommandError(`The config declares ${name} twice.`);
	}
	bindings.set(name, type);
}

// The bindings and schedules the generated Cloudflare config declares.
export function expectedFromConfig(config: VoidConfigObject): ExpectedArtifact {
	const record = z.record(z.string(), z.unknown()).parse(config);
	for (const field of UNCHECKED_BINDING_FIELDS) {
		if (record[field] !== undefined) {
			throw new CommandError(
				`The config declares ${field}, which pnpm check:deploy cannot compare yet; add it to BINDING_LISTS in scripts/testing/deploy-artifact.ts.`
			);
		}
	}
	const parsed = configSchema.parse(config);
	const bindings = new Map<string, string>();
	for (const [name, value] of Object.entries(parsed.vars ?? {})) {
		addBinding(
			bindings,
			name,
			stringSchema.safeParse(value).success ? "text" : "json"
		);
	}
	for (const [field, [key, type]] of Object.entries(BINDING_LISTS)) {
		for (const entry of z
			.array(bindingEntrySchema)
			.parse(record[field] ?? [])) {
			addBinding(bindings, bindingName(entry, key, field), type);
		}
	}
	for (const [field, type] of Object.entries(BINDING_OBJECTS)) {
		if (record[field] !== undefined) {
			addBinding(
				bindings,
				bindingName(
					bindingEntrySchema.parse(record[field]),
					"binding",
					field
				),
				type
			);
		}
	}
	return { bindings, crons: [...(parsed.triggers?.crons ?? [])].sort() };
}

const workerOutputSchema = z.looseObject({
	workers: z.looseObject({
		default: z.looseObject({
			config: z.looseObject({
				env: z
					.record(z.string(), z.looseObject({ type: z.string() }))
					.optional(),
				triggers: z
					.array(
						z.looseObject({
							type: z.string(),
							schedule: z.string().optional(),
						})
					)
					.optional(),
				manifest: z.looseObject({
					mainModule: z.string(),
					modules: z.record(
						z.string(),
						z.looseObject({ type: z.string() })
					),
				}),
			}),
		}),
	}),
});

export type ArtifactModule = {
	readonly type: string;
	// The text of an ES module; null for other module types.
	readonly source: string | null;
};

export type Artifact = {
	readonly mainModule: string;
	readonly modules: ReadonlyMap<string, ArtifactModule>;
	// Binding name -> type.
	readonly bindings: ReadonlyMap<string, string>;
	readonly schedules: ReadonlyArray<string>;
};

function readModuleSource(bundleDirectory: string, name: string): string {
	const file = path.join(bundleDirectory, name);
	const text = readFileSync(file, "utf8");
	if (Buffer.byteLength(text) > MODULE_BYTES_MAX) {
		throw new CommandError(
			`${name} exceeds MODULE_BYTES_MAX (${MODULE_BYTES_MAX} bytes).`
		);
	}
	return text;
}

export function readArtifact(
	output: VoidConfigObject,
	bundleDirectory: string
): Artifact {
	const { config } = workerOutputSchema.parse(output).workers.default;
	const names = Object.keys(config.manifest.modules);
	if (names.length > ARTIFACT_MODULES_MAX) {
		throw new CommandError(
			`${names.length} modules exceed ARTIFACT_MODULES_MAX (${ARTIFACT_MODULES_MAX}).`
		);
	}
	const modules = new Map<string, ArtifactModule>();
	for (const [name, { type }] of Object.entries(config.manifest.modules)) {
		modules.set(name, {
			type,
			source:
				type === "esm" ? readModuleSource(bundleDirectory, name) : null,
		});
	}
	const bindings = new Map<string, string>();
	for (const [name, { type }] of Object.entries(config.env ?? {})) {
		bindings.set(name, type);
	}
	const schedules: Array<string> = [];
	for (const trigger of config.triggers ?? []) {
		if (trigger.type === "scheduled" && trigger.schedule !== undefined) {
			schedules.push(trigger.schedule);
		}
	}
	return {
		mainModule: config.manifest.mainModule,
		modules,
		bindings,
		schedules: schedules.sort(),
	};
}

// Static, re-export and dynamic import specifiers that start with ./ or ../.
// TypeScript's pre-processor scans tokens, so specifiers quoted inside
// strings and comments (React's error text names './MyComponent') do not count.
export function relativeImports(source: string): ReadonlyArray<string> {
	const { importedFiles } = ts.preProcessFile(source, true, true);
	const found = new Set<string>();
	for (const { fileName } of importedFiles) {
		if (fileName.startsWith("./") || fileName.startsWith("../")) {
			found.add(fileName);
		}
	}
	return [...found];
}

function unresolvedImports(artifact: Artifact): ReadonlyArray<string> {
	const problems: Array<string> = [];
	for (const [name, module] of artifact.modules) {
		if (module.source === null) {
			continue;
		}
		for (const specifier of relativeImports(module.source)) {
			const target = path.posix.normalize(
				path.posix.join(path.posix.dirname(name), specifier)
			);
			if (!artifact.modules.has(target)) {
				problems.push(
					`${name} imports ${specifier}, which is not in the bundle.`
				);
			}
		}
	}
	return problems;
}

function bindingProblems(
	actual: ReadonlyMap<string, string>,
	expected: ReadonlyMap<string, string>
): ReadonlyArray<string> {
	const problems: Array<string> = [];
	for (const [name, type] of expected) {
		const found = actual.get(name);
		if (found === undefined) {
			problems.push(`The Worker is missing the ${type} binding ${name}.`);
		} else if (found !== type) {
			problems.push(
				`${name} is a ${found} binding; the config declares ${type}.`
			);
		}
	}
	for (const [name, type] of actual) {
		if (!expected.has(name)) {
			problems.push(
				`The Worker has a ${type} binding ${name} the config does not declare.`
			);
		}
	}
	return problems;
}

// Every reason the artifact would not deploy as configured; empty means none.
export function verifyArtifact(
	artifact: Artifact,
	expected: ExpectedArtifact
): ReadonlyArray<string> {
	const problems: Array<string> = [];
	if (!artifact.modules.has(artifact.mainModule)) {
		problems.push(
			`The main module ${artifact.mainModule} is not in the bundle.`
		);
	}
	problems.push(
		...unresolvedImports(artifact),
		...bindingProblems(artifact.bindings, expected.bindings),
		...artifactSecretProblems(artifact.bindings)
	);
	const schedules = artifact.schedules.join(", ");
	const crons = expected.crons.join(", ");
	if (schedules !== crons) {
		problems.push(
			`The Worker runs on [${schedules}]; the config declares triggers.crons [${crons}]. Void publishes the schedules of crons/*.ts, so keep both the same.`
		);
	}
	return problems;
}

export function storeBindings(artifact: Artifact): ReadonlyArray<string> {
	return [...artifact.bindings]
		.flatMap(([name, type]) =>
			type === "secrets-store-secret" ? [name] : []
		)
		.sort();
}

// Void bundles crons/ separately and copies only that bundle's entry file, so
// a chunk the entry imports is missing from the published Worker.
export function cronBundleHint(message: string): string {
	if (!message.includes("__void_handlers")) {
		return "";
	}
	return (
		"\nA crons/ module's import graph split into chunks, and Void publishes only the entry file. " +
		"Import the job module (src/worker/scheduled-cleanup.ts), not the API Worker or anything that uses a dynamic import()."
	);
}
