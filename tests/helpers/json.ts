import type { TestContext } from "node:test";
import { z } from "zod";

export type JsonValue =
	| string
	| number
	| boolean
	| null
	| ReadonlyArray<JsonValue>
	| { readonly [key: string]: JsonValue | undefined };

export function captureFormattedLogs(t: TestContext): Array<string> {
	const logged: Array<string> = [];
	for (const method of ["log", "info", "warn", "error", "debug"] as const) {
		t.mock.method(console, method, (...args: Array<unknown>) => {
			logged.push(
				args
					.map((arg) => {
						const parsed = z.string().safeParse(arg);
						return parsed.success
							? parsed.data
							: JSON.stringify(arg);
					})
					.join(" ")
			);
		});
	}
	return logged;
}
