import { JSDOM } from "jsdom";
import type { TestContext } from "node:test";

export function installJsdomGlobals(
	t: TestContext,
	html = "",
	options: {
		readonly url?: string;
		readonly descriptors?: Record<string, PropertyDescriptor>;
	} = {}
): JSDOM {
	const dom = new JSDOM(html, options.url ? { url: options.url } : undefined);
	const entries: Array<[string, PropertyDescriptor]> = [
		["window", { value: dom.window, configurable: true }],
		["document", { value: dom.window.document, configurable: true }],
	];
	if (options.url) {
		entries.push([
			"sessionStorage",
			{ value: dom.window.sessionStorage, configurable: true },
		]);
	}
	entries.push(...Object.entries(options.descriptors ?? {}));
	const previous = new Map<string, PropertyDescriptor | undefined>();
	for (const [key] of entries) {
		if (!previous.has(key)) {
			previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		}
	}
	for (const [key, descriptor] of entries) {
		Object.defineProperty(globalThis, key, descriptor);
	}
	t.after(() => {
		dom.window.close();
		for (const [key, descriptor] of previous) {
			if (descriptor) {
				Object.defineProperty(globalThis, key, descriptor);
			} else {
				Reflect.deleteProperty(globalThis, key);
			}
		}
	});
	return dom;
}
