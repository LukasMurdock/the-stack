import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import type { SpawnSyncReturns } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test, { after, before, describe } from "node:test";
import { z } from "zod";

const antiSlopCodes = [
	"no-chained-type-assertions",
	"no-widen-then-assert",
	"no-object-parameters",
	"no-unknown-type-aliases",
	"no-module-mocking",
	"no-reduce-accumulator-copy",
	"require-safety-comment-for-type-assertion",
].map((rule) => `anti-slop(${rule})`);

const invalidProbes = [
	{
		name: "invalid.ts",
		source: `
import { vi } from 'vitest';
declare const input: unknown;
export const chained = input as unknown as { id: string };
const widened: unknown = { id: 'known' };
export const narrowed = widened as { id: string };
export function opaque(value: object) { return value; }
export type Payload = unknown;
vi.mock('./module');
const values = [1, 2];
export const copied = values.reduce((acc: number[], item) => acc.concat([item]), []);
export const spread = values.reduce((acc: number[], item) => [...acc, item], []);
`,
		expected: [...antiSlopCodes, "oxc(no-accumulating-spread)"],
	},
	{
		name: "invalid.js",
		source: `
import { vi } from 'vitest';
vi.mock('./module');
const values = [1, 2];
export const copied = values.reduce((acc, item) => acc.concat([item]), []);
export const spread = values.reduce((acc, item) => [...acc, item], []);
`,
		expected: [
			"anti-slop(no-module-mocking)",
			"anti-slop(no-reduce-accumulator-copy)",
			"oxc(no-accumulating-spread)",
		],
	},
	{
		name: "framework.tsx",
		source: `
import { QueryClient, useQuery } from '@tanstack/react-query';
import { createFileRoute } from '@tanstack/react-router';
import { useState } from 'react';
const db = { delete: (_table: unknown) => ({}) };
const users = {};
export const value: any = 1;
export const Route = createFileRoute('/$invalid-param')({});
export function Component({ id }: { id: string }) {
  const client = new QueryClient();
  if (id) useState(0);
  const query = useQuery({ queryKey: ['item'], queryFn: () => Promise.resolve(id) });
  db.delete(users);
  // oxlint-disable-next-line drizzle/enforce-delete-with-where -- Exercise inline suppression.
  db.delete(users);
  return <div>{query.data}{String(client)}</div>;
}
`,
		expected: [
			"typescript(no-explicit-any)",
			"react-hooks(rules-of-hooks)",
			"@tanstack/query(stable-query-client)",
			"@tanstack/query(exhaustive-deps)",
			"@tanstack/router(route-param-names)",
			"drizzle(enforce-delete-with-where)",
			"react-refresh(only-export-components)",
		],
	},
] as const;

// TanStack's router plugin owns HMR for split route components, and shadcn
// files export variants beside components: the rule is noise in both.
const fastRefreshExempt = ["src/react-app/routes", "src/components/ui"];

describe("configured oxlint probes", () => {
	let invalidDirectory = "";
	let validDirectory = "";
	let invalidResult: SpawnSyncReturns<string> | undefined;
	let validResult: SpawnSyncReturns<string> | undefined;

	before(() => {
		invalidDirectory = mkdtempSync(join(tmpdir(), "stack-lint-invalid-"));
		for (const probe of invalidProbes) {
			writeFileSync(join(invalidDirectory, probe.name), probe.source);
		}
		invalidResult = spawnSync(
			"pnpm",
			[
				"exec",
				"oxlint",
				"-c",
				"oxlint.config.ts",
				"--format",
				"json",
				...invalidProbes.map((probe) =>
					join(invalidDirectory, probe.name)
				),
				...fastRefreshExempt,
			],
			{ encoding: "utf8", timeout: 60_000 }
		);

		validDirectory = mkdtempSync(join(tmpdir(), "stack-anti-slop-valid-"));
		const validFile = join(validDirectory, "valid.ts");
		writeFileSync(
			validFile,
			`
export function asReadonly(items: Array<string>) {
  // SAFETY: readonly view preserves the element type without exposing mutators.
  return items as ReadonlyArray<string>;
}
export const values = [1, 2].reduce((acc: Array<number>, item) => { acc.push(item); return acc; }, []);
export const user = { id: 'known' } satisfies { id: string };
`
		);
		validResult = spawnSync(
			"pnpm",
			[
				"exec",
				"oxlint",
				"-c",
				"oxlint.config.ts",
				"--format",
				"json",
				validFile,
			],
			{ encoding: "utf8", timeout: 60_000 }
		);
	});

	after(() => {
		if (invalidDirectory !== "") {
			rmSync(invalidDirectory, { force: true, recursive: true });
		}
		if (validDirectory !== "") {
			rmSync(validDirectory, { force: true, recursive: true });
		}
	});

	test("configured lint rules reject each unsafe probe in one CLI invocation", () => {
		assert.ok(invalidResult);
		assert.equal(invalidResult.status, 1, invalidResult.stderr);
		const diagnostics = z
			.object({
				diagnostics: z.array(
					z.object({
						filename: z.string(),
						code: z.string(),
						severity: z.string(),
					})
				),
			})
			.parse(JSON.parse(invalidResult.stdout)).diagnostics;
		for (const probe of invalidProbes) {
			const codes = diagnostics
				.filter(
					(diagnostic) =>
						resolve(diagnostic.filename) ===
							join(invalidDirectory, probe.name) &&
						(probe.name === "framework.tsx" ||
							diagnostic.severity === "error")
				)
				.map((diagnostic) => diagnostic.code);
			for (const code of probe.expected) {
				assert.ok(
					codes.includes(code),
					`${probe.name}: missing ${code}`
				);
			}
			if (probe.name === "framework.tsx") {
				assert.equal(
					codes.filter(
						(code) => code === "drizzle(enforce-delete-with-where)"
					).length,
					1
				);
			}
		}
		const exemptHits = diagnostics.filter(
			(diagnostic) =>
				diagnostic.code === "react-refresh(only-export-components)" &&
				fastRefreshExempt.some((exempt) =>
					resolve(diagnostic.filename).startsWith(resolve(exempt))
				)
		);
		assert.deepEqual(exemptHits, []);
	});

	test("precise types, local accumulator mutation, and justified assertions remain valid", () => {
		assert.ok(validResult);
		assert.equal(
			validResult.status,
			0,
			`${validResult.stdout}\n${validResult.stderr}`
		);
	});
});

test("Oxlint and its plugin API upgrade together at exact matching versions", () => {
	const manifest = z
		.object({
			devDependencies: z.object({
				oxlint: z.string(),
				"@oxlint/plugins": z.string(),
			}),
		})
		.parse(
			JSON.parse(
				readFileSync(
					new URL("../../package.json", import.meta.url),
					"utf8"
				)
			)
		);
	assert.match(manifest.devDependencies.oxlint, /^\d+\.\d+\.\d+$/);
	assert.equal(
		manifest.devDependencies.oxlint,
		manifest.devDependencies["@oxlint/plugins"]
	);
});
