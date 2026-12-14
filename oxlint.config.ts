import cloudflare from "@cloudflare/oxlint-config";
import landminesRecommended from "@interfere/landmines/configs/recommended.json" with { type: "json" };
import { defineConfig } from "oxlint";
import type { OxlintConfig } from "oxlint";

const landminesConfig: OxlintConfig = {
	jsPlugins: landminesRecommended.jsPlugins,
	rules: Object.fromEntries(
		Object.entries(landminesRecommended.rules).map(([name, severity]) => {
			if (
				severity !== "error" &&
				severity !== "warn" &&
				severity !== "off"
			) {
				throw new Error(
					`Unexpected landmines severity for ${name}: ${severity}`
				);
			}
			return [name, severity];
		})
	),
};

export default defineConfig({
	extends: [cloudflare, landminesConfig],
	env: cloudflare.env,
	ignorePatterns: [
		...(cloudflare.ignorePatterns ?? []),
		"dist/**",
		"**/routeTree.gen.ts",
		"src/tokens/generated/**",
		"worker-configuration.d.ts",
		".astro/**",
		".tanstack/**",
		".wrangler/**",
		".void/**",
		".proof/**",
		".tmp-jscpd/**",
		"tools/oxlint/anti-slop/**",
		".agent/**",
		".agents/**",
		".claude/**",
		".codex/**",
		".opencode/**",
		".continue/**",
		".cursor/**",
		".gemini/**",
		".pi/**",
		".roo/**",
		".windsurf/**",
	],
	jsPlugins: [
		{
			name: "anti-slop",
			specifier: "./tools/oxlint/anti-slop/index.ts",
		},
	],
	rules: {
		// Vendored anti-slop rules (type-level safety and accumulator hygiene).
		"anti-slop/no-array-filter-map": "error",
		"anti-slop/no-chained-type-assertions": "error",
		"anti-slop/no-conditional-empty-object-spread": "error",
		"anti-slop/no-known-value-widening": "error",
		"anti-slop/no-widen-then-assert": "error",
		"anti-slop/no-object-parameters": "error",
		"anti-slop/no-reflect-apply": "error",
		"anti-slop/no-unknown-type-aliases": "error",
		"anti-slop/no-module-mocking": "error",
		"anti-slop/no-reduce-accumulator-copy": "error",
		"anti-slop/no-runtime-typeof": "error",
		"anti-slop/no-shape-in-symbol-names": "error",
		"anti-slop/no-unknown-parameters": "error",
		"anti-slop/require-safety-comment-for-type-assertion": "error",
		complexity: ["error", 20],
		"max-lines": [
			"error",
			{ max: 500, skipBlankLines: true, skipComments: true },
		],
		"no-nested-ternary": "error",
		"oxc/no-accumulating-spread": "error",
		"import/no-cycle": ["error", { maxDepth: 3 }],

		// Node's built-in test runner registers promises returned by test/describe/it.
		"typescript/no-floating-promises": [
			"error",
			{
				allowForKnownSafeCalls: [
					{
						from: "package",
						name: ["test", "describe", "it"],
						package: "node:test",
					},
				],
			},
		],
		// TanStack Router redirects are thrown by design in route loaders/beforeLoad.
		"typescript/only-throw-error": [
			"error",
			{
				allow: [
					{
						from: "package",
						name: "Redirect",
						package: "@tanstack/router-core",
					},
				],
			},
		],
		// False-positives on Zod's schema.catch(...) fallback method in search/contract schemas.
		"unicorn/prefer-top-level-await": "off",
	},
	overrides: [
		{
			files: ["scripts/**", ".github/scripts/**", "tools/**"],
			rules: {
				"no-console": "off",
			},
		},
		{
			files: ["**/*.tsx"],
			rules: {
				"@typescript-eslint/no-misused-promises": [
					"error",
					{ checksVoidReturn: { attributes: false } },
				],
			},
		},
		{
			files: ["src/**/*.astro"],
			globals: {
				Astro: "readonly",
			},
		},
		{
			files: ["**/*.{ts,tsx}"],
			plugins: ["typescript", "react"],
			jsPlugins: [
				"@tanstack/eslint-plugin-query",
				"@tanstack/eslint-plugin-router",
				"eslint-plugin-drizzle",
				"eslint-plugin-react-refresh",
				{
					name: "react-hooks-compat",
					specifier: "eslint-plugin-react-hooks",
				},
			],
			rules: {
				// Preserve strictness on tests where @cloudflare/oxlint-config relaxes it.
				"typescript/no-explicit-any": "error",
				"typescript/switch-exhaustiveness-check": [
					"error",
					{ considerDefaultExhaustiveForUnions: false },
				],
				// Keep node:test and TanStack Router Redirect allowances active in TS files
				// (inherited @cloudflare/oxlint-config overrides re-declare these rules).
				"typescript/no-floating-promises": [
					"error",
					{
						allowForKnownSafeCalls: [
							{
								from: "package",
								name: ["test", "describe", "it"],
								package: "node:test",
							},
						],
					},
				],
				"typescript/only-throw-error": [
					"error",
					{
						allow: [
							{
								from: "package",
								name: "Redirect",
								package: "@tanstack/router-core",
							},
						],
					},
				],
				"@tanstack/query/exhaustive-deps": "error",
				"@tanstack/query/no-rest-destructuring": "warn",
				"@tanstack/query/stable-query-client": "error",
				"@tanstack/query/no-unstable-deps": "error",
				"@tanstack/query/infinite-query-property-order": "error",
				"@tanstack/query/no-void-query-fn": "error",
				"@tanstack/query/mutation-property-order": "error",
				"@tanstack/router/create-route-property-order": "warn",
				"@tanstack/router/route-param-names": "error",
				"drizzle/enforce-delete-with-where": "error",
				"drizzle/enforce-update-with-where": "error",
				"react/rules-of-hooks": "error",
				"react/button-has-type": "error",
				"react/exhaustive-deps": "warn",
				"react/static-components": "error",
				"react/use-memo": "error",
				"react/preserve-manual-memoization": "error",
				"react/incompatible-library": "warn",
				"react/immutability": "error",
				"react/globals": "error",
				"react/refs": "error",
				"react/set-state-in-effect": "error",
				"react/error-boundaries": "error",
				"react/purity": "error",
				"react/set-state-in-render": "error",
				"react/unsupported-syntax": "warn",
				"react-refresh/only-export-components": [
					"warn",
					{ allowConstantExport: true },
				],
				"react-hooks-compat/config": "error",
				"react-hooks-compat/gating": "error",
			},
		},
		{
			files: [
				"src/react-app/routes/**/*.tsx",
				"src/components/ui/**/*.tsx",
			],
			rules: {
				// TanStack Router's Vite plugin (autoCodeSplitting: true) extracts route
				// components into their own HMR-capable modules; UI primitives export
				// variants beside components.
				"react-refresh/only-export-components": "off",
			},
		},
	],
});
