import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { z } from "zod";

export type DocumentationFile = Readonly<{ path: string; content: string }>;
export type DocumentationIssue = Readonly<{ file: string; message: string }>;

type PathExists = (repositoryPath: string) => boolean;

const rootDocumentNames = new Set([
	"AGENTS.md",
	"CONTRIBUTING.md",
	"GOTCHAS.md",
	"README.md",
	"SECURITY.md",
]);

// pnpm's own commands; any other `pnpm <name>` must be a package script or
// explicitly documented external command.
const pnpmCommands = new Set([
	"add",
	"audit",
	"dlx",
	"exec",
	"install",
	"i",
	"list",
	"ls",
	"outdated",
	"remove",
	"store",
	"update",
	"why",
]);

// External commands deliberately cited in repo docs (none by default).
const externalPnpmCommands = new Set<string>();

function withoutFencedCode(markdown: string): string {
	return markdown.replaceAll(/^```[^\n]*\n[\s\S]*?^```\s*$/gmu, "");
}

function documentedPnpmScripts(markdown: string): Array<string> {
	const code = [
		...[...markdown.matchAll(/^```[^\n]*\n([\s\S]*?)^```\s*$/gmu)].map(
			([, block = ""]) => block
		),
		...[...withoutFencedCode(markdown).matchAll(/`([^`\n]+)`/gu)].map(
			([, span = ""]) => span
		),
	];
	return code.flatMap((text) =>
		[
			...text.matchAll(
				/(?<![\w/-])pnpm\s+(?:run\s+)?([a-z][\w:.-]*\*?)/gu
			),
		].flatMap(([, name = ""]) => {
			const cleaned = name.replace(/[.:]+$/u, "");
			return !pnpmCommands.has(cleaned) &&
				!externalPnpmCommands.has(cleaned)
				? [cleaned]
				: [];
		})
	);
}

function namesScript(name: string, scripts: ReadonlySet<string>): boolean {
	if (!name.endsWith("*")) {
		return scripts.has(name);
	}
	const family = name.slice(0, -1);
	return [...scripts].some((script) => script.startsWith(family));
}

function localDestinations(markdown: string): Array<string> {
	const destinations: Array<string> = [];
	const source = withoutFencedCode(markdown);
	const links = source.matchAll(/!?\[[^\]]*\]\(([^)]+)\)/gu);
	for (const match of links) {
		const destination = match[1]?.trim() ?? "";
		const unwrapped = destination.startsWith("<")
			? destination.slice(1, destination.indexOf(">"))
			: (destination.split(/\s+["']/u, 1)[0] ?? "");
		if (
			unwrapped &&
			!unwrapped.startsWith("#") &&
			!unwrapped.startsWith("http://") &&
			!unwrapped.startsWith("https://") &&
			!unwrapped.startsWith("mailto:")
		) {
			destinations.push(unwrapped);
		}
	}
	return destinations;
}

function resolveDestination(
	sourceFile: string,
	destination: string
): string | null {
	const encodedPath = destination.split("#", 1)[0] ?? "";
	if (!encodedPath) {
		return null;
	}
	let decodedPath: string;
	try {
		decodedPath = decodeURIComponent(encodedPath);
	} catch {
		return null;
	}
	if (path.posix.isAbsolute(decodedPath)) {
		return decodedPath;
	}
	return path.posix.normalize(
		path.posix.join(path.posix.dirname(sourceFile), decodedPath)
	);
}

export function validateDocumentation(
	files: ReadonlyArray<DocumentationFile>,
	pathExists: PathExists,
	packageScripts: ReadonlySet<string>,
	skipScriptFiles: ReadonlySet<string> = new Set()
): Array<DocumentationIssue> {
	const issues: Array<DocumentationIssue> = [];
	const filePaths = new Set(files.map((file) => file.path));

	for (const file of files) {
		for (const destination of localDestinations(file.content)) {
			const target = resolveDestination(file.path, destination);
			if (!target) {
				issues.push({
					file: file.path,
					message: `cannot decode local link: ${destination}`,
				});
				continue;
			}
			if (target.startsWith("/")) {
				issues.push({
					file: file.path,
					message: `local link must be repository-relative: ${destination}`,
				});
				continue;
			}
			if (!filePaths.has(target) && !pathExists(target)) {
				issues.push({
					file: file.path,
					message: `local link does not resolve: ${destination}`,
				});
			}
		}
	}

	for (const file of files) {
		if (skipScriptFiles.has(file.path)) {
			continue;
		}
		for (const name of new Set(documentedPnpmScripts(file.content))) {
			if (!namesScript(name, packageScripts)) {
				issues.push({
					file: file.path,
					message: `pnpm ${name} is not a package script`,
				});
			}
		}
	}

	return issues.sort(
		(left, right) =>
			left.file.localeCompare(right.file) ||
			left.message.localeCompare(right.message)
	);
}

function collectMarkdown(
	directory: string,
	repositoryRoot: string
): Array<DocumentationFile> {
	if (!existsSync(directory)) {
		return [];
	}
	const files: Array<DocumentationFile> = [];
	for (const entry of readdirSync(directory, { withFileTypes: true }).sort(
		(left, right) => left.name.localeCompare(right.name)
	)) {
		const absolutePath = path.join(directory, entry.name);
		if (entry.isDirectory()) {
			files.push(...collectMarkdown(absolutePath, repositoryRoot));
		} else if (entry.isFile() && entry.name.endsWith(".md")) {
			files.push({
				path: path
					.relative(repositoryRoot, absolutePath)
					.split(path.sep)
					.join(path.posix.sep),
				content: readFileSync(absolutePath, "utf8"),
			});
		}
	}
	return files;
}

export function readPermanentDocumentation(
	repositoryRoot: string
): Array<DocumentationFile> {
	const rootFiles = [...rootDocumentNames]
		.sort()
		.filter((name) => existsSync(path.join(repositoryRoot, name)))
		.map((name) => ({
			path: name,
			content: readFileSync(path.join(repositoryRoot, name), "utf8"),
		}));
	return [
		...rootFiles,
		...collectMarkdown(path.join(repositoryRoot, "docs"), repositoryRoot),
	];
}

const packageManifestSchema = z.object({
	scripts: z.record(z.string(), z.string()),
});

function readPackageScripts(repositoryRoot: string): Set<string> {
	const manifest = packageManifestSchema.parse(
		JSON.parse(
			readFileSync(path.join(repositoryRoot, "package.json"), "utf8")
		)
	);
	return new Set(Object.keys(manifest.scripts));
}

// Historical/research docs may mention superseded scripts (e.g. old Void commands
// in GOTCHAS.md "Incorrect:" examples or docs/research/).
const historicalScriptDocs = new Set([
	"GOTCHAS.md",
	"docs/DEPLOYMENT_GUIDE.md",
	"docs/deploy_greenfield.md",
	"docs/deploy_never-take-down-production.md",
]);

export function checkDocumentation(
	repositoryRoot: string
): Array<DocumentationIssue> {
	const files = readPermanentDocumentation(repositoryRoot);
	const skipScriptFiles = new Set([
		...historicalScriptDocs,
		...files
			.filter((file) => file.path.startsWith("docs/research/"))
			.map((file) => file.path),
	]);
	return validateDocumentation(
		files,
		(repositoryPath) =>
			existsSync(path.join(repositoryRoot, repositoryPath)),
		readPackageScripts(repositoryRoot),
		skipScriptFiles
	);
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
	const repositoryRoot = path.resolve(import.meta.dirname, "../..");
	const issues = checkDocumentation(repositoryRoot);
	if (issues.length) {
		for (const issue of issues) {
			process.stderr.write(`${issue.file}: ${issue.message}\n`);
		}
		process.exitCode = 1;
	} else {
		process.stdout.write("Documentation check passed.\n");
	}
}
