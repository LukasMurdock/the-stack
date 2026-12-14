import type { JsonValue } from "./json";

// String get/put/delete over a Map, counting writes, for code that uses only those.
export type FakeKvHooks = {
	readonly onGet?: (key: string) => Promise<string | null> | string | null;
	readonly onPut?: (key: string, value: string) => Promise<void> | void;
	readonly onDelete?: (key: string) => Promise<void> | void;
};

export function fakeKv(
	initial: Record<string, string> = {},
	hooks: FakeKvHooks = {}
) {
	const stored = new Map(Object.entries(initial));
	let putsCount = 0;
	const kv = {
		async get(key: string): Promise<string | null> {
			if (hooks.onGet) {
				return hooks.onGet(key);
			}
			return stored.get(key) ?? null;
		},
		async put(key: string, value: string): Promise<void> {
			putsCount += 1;
			if (hooks.onPut) {
				await hooks.onPut(key, value);
				return;
			}
			stored.set(key, value);
		},
		async delete(key: string): Promise<void> {
			if (hooks.onDelete) {
				await hooks.onDelete(key);
				return;
			}
			// oxlint-disable-next-line drizzle/enforce-delete-with-where -- Removes one key from an in-memory Map.
			stored.delete(key);
		},
	};
	return {
		kv,
		// SAFETY: the code under test calls only string get, put, and delete.
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Narrow test KVNamespace subset adapter.
		binding: kv as KVNamespace,
		stored,
		putsCount: () => putsCount,
	};
}

// JSON get and string put over a Map, recording written keys.
export function fakeJsonKv(initial: Record<string, string> = {}) {
	const stored = new Map(Object.entries(initial));
	const writes: Array<string> = [];
	const kv = {
		async get(key: string): Promise<JsonValue> {
			const value = stored.get(key);
			return value === undefined
				? null
				: new Response(value).json<JsonValue>();
		},
		async put(key: string, value: string): Promise<void> {
			stored.set(key, value);
			writes.push(key);
		},
	};
	return {
		kv,
		// SAFETY: callers exercise only JSON get and string put on this fixture KV.
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Narrow test KVNamespace subset adapter.
		binding: kv as KVNamespace,
		stored,
		writes,
	};
}
