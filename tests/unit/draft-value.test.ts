import assert from "node:assert/strict";
import test from "node:test";
import { act, createElement, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { useDraftValue } from "../../src/react-app/hooks/useDraftValue";
import { installJsdomGlobals } from "../helpers/jsdom";

test("drafts follow server data until edited, preserve edits during refetches, and reset across records", async (t) => {
	const dom = installJsdomGlobals(t, "<div id='root'></div>", {
		descriptors: {
			IS_REACT_ACT_ENVIRONMENT: { value: true, configurable: true },
		},
	});
	const container = dom.window.document.getElementById("root")!;
	const root = createRoot(container);
	let draft: ReturnType<typeof useDraftValue<string>> | undefined;
	function Field({
		initialValue,
		scope,
	}: {
		initialValue: string;
		scope: string;
	}) {
		const current = useDraftValue(initialValue, scope);
		useLayoutEffect(() => {
			draft = current;
		});
		return createElement("output", null, current.value);
	}
	async function render(initialValue: string, scope = "a") {
		await act(async () => {
			root.render(createElement(Field, { initialValue, scope }));
		});
		return container.textContent;
	}
	try {
		assert.equal(await render(""), "");
		assert.equal(await render("loaded"), "loaded");
		await act(async () => {
			draft!.setValue("edited");
		});
		assert.equal(await render("refetched"), "edited");
		await act(async () => {
			draft!.setValue((value) => `${value}!`);
		});
		assert.equal(container.textContent, "edited!");
		await act(async () => {
			draft!.reset();
		});
		assert.equal(container.textContent, "refetched");
		await act(async () => {
			draft!.setValue("unsaved");
		});
		const staleReset = draft!.reset;
		assert.equal(await render("other record", "b"), "other record");
		await act(async () => {
			draft!.setValue("other edit");
		});
		await act(async () => {
			staleReset();
		});
		assert.equal(container.textContent, "other edit");
		assert.equal(await render("returned", "a"), "returned");
	} finally {
		await act(async () => {
			root.unmount();
		});
	}
});
