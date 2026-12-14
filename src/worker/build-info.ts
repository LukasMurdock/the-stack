// Replaced by Vite's `define` in astro.config.mjs; absent when tests import
// Worker modules directly.
declare const __STACK_COMMIT__: string | null | undefined;

function readBuildCommit(): string | null {
	try {
		return __STACK_COMMIT__ ?? null;
	} catch {
		return null;
	}
}

export const buildCommit: string | null = readBuildCommit();
