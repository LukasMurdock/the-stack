import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { formatDate, plural } from "../../src/react-app/ui/format";
import { visibleItems } from "../../src/react-app/ui/overflowItems";
import type { OverflowItem } from "../../src/react-app/ui/overflowItems";
import { Unit } from "../../src/react-app/ui/Unit";
import { queryState, rowsState } from "../../src/react-app/ui/unitState";

const query = (isPending: boolean, isError: boolean) => ({
	isPending,
	isError,
	refetch() {},
});

test("a Unit's state follows its query: loading, then error, then empty or ready", () => {
	assert.equal(queryState(query(true, false), 0, "None").kind, "loading");
	assert.equal(queryState(query(false, true), 3, "None").kind, "error");
	assert.deepEqual(queryState(query(false, false), 0, "None"), {
		kind: "empty",
		title: "None",
	});
	assert.equal(queryState(query(false, false), 2, "None").kind, "ready");
	assert.equal(rowsState(0, "None").kind, "empty");
	assert.equal(rowsState(1, "None").kind, "ready");
});

const renderUnit = (state: Parameters<typeof Unit>[0]["state"]) =>
	renderToStaticMarkup(
		createElement(Unit, { title: "Members", state }, "ROWS")
	);

const overflowAction = (label: string): OverflowItem => ({
	label,
	onSelect() {},
});

const overflowLabels = (items: Array<OverflowItem>) =>
	visibleItems(items).map((item) =>
		item === "separator" ? "|" : item.label
	);

test("a Unit shows its rows only when ready, and owns the other states' copy", () => {
	assert.match(renderUnit({ kind: "ready" }), /ROWS/);
	const empty = renderUnit({ kind: "empty", title: "No members yet" });
	assert.doesNotMatch(empty, /ROWS/);
	assert.match(empty, /No members yet/);
	const failed = renderUnit({ kind: "error", retry() {} });
	assert.match(failed, /role="alert"/);
	assert.match(failed, /Couldn(&#x27;|')t load members/);
	assert.match(failed, /Try again/);
	assert.match(renderUnit({ kind: "loading" }), /aria-busy="true"/);
});

test("overflow menus drop leading, trailing and doubled separators", () => {
	assert.deepEqual(
		overflowLabels([
			"separator",
			overflowAction("A"),
			"separator",
			"separator",
			overflowAction("B"),
		]),
		["A", "|", "B"]
	);
	// A member whose only action is removal: no stray divider above it.
	assert.deepEqual(overflowLabels(["separator", overflowAction("Remove")]), [
		"Remove",
	]);
	assert.deepEqual(overflowLabels([overflowAction("A"), "separator"]), ["A"]);
	assert.deepEqual(overflowLabels(["separator"]), []);
});

test("counts and dates read as people say them", () => {
	assert.equal(plural(1, "member"), "1 member");
	assert.equal(plural(1204, "member"), "1,204 members");
	assert.equal(plural(0, "project"), "0 projects");
	const now = new Date(2026, 9, 18).getTime();
	assert.equal(formatDate(new Date(2026, 9, 25).getTime(), now), "Oct 25");
	assert.equal(
		formatDate(new Date(2027, 0, 2).getTime(), now),
		"Jan 2, 2027"
	);
});
