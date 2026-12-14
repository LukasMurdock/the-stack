import { useEffect } from "react";
import type { RefObject } from "react";
import { z } from "zod";
import { WIDE } from "./feedbackTypes";
import type { Report, Status } from "./feedbackTypes";

const editableTargetSchema = z.object({
	isContentEditable: z.boolean(),
	tagName: z.string(),
	closest: z.custom<(selector: string) => Element | null>(
		(value) => z.function().safeParse(value).success
	),
});

const reportDatasetSchema = z.object({
	dataset: z.object({
		report: z.string().optional(),
	}),
});

export function reportIdFromTarget(target: EventTarget | null): string | null {
	const parsed = reportDatasetSchema.safeParse(target);
	if (parsed.success && parsed.data.dataset.report) {
		return parsed.data.dataset.report;
	}
	return null;
}

function isInteractiveTarget(target: EventTarget | null, key: string): boolean {
	const parsed = editableTargetSchema.safeParse(target);
	if (!parsed.success) {
		return false;
	}
	const el = parsed.data;
	return (
		el.isContentEditable ||
		/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) ||
		(key !== "?" && Boolean(el.closest("[role=listbox],[role=dialog]")))
	);
}

type ShortcutHandlers = {
	focusSearch: () => void;
	toggleHelp: () => void;
	step: (by: number) => void;
	triage: () => void;
	resolve: () => void;
	reopen: () => void;
	createIssue: () => void;
	undo: () => void;
};

function runShortcutAction(key: string, handlers: ShortcutHandlers): boolean {
	switch (key) {
		case "/":
			handlers.focusSearch();
			return true;
		case "?":
			handlers.toggleHelp();
			return true;
		case "j":
			handlers.step(1);
			return true;
		case "k":
			handlers.step(-1);
			return true;
		case "t":
			handlers.triage();
			return true;
		case "e":
			handlers.resolve();
			return true;
		case "n":
			handlers.reopen();
			return true;
		case "i":
			handlers.createIssue();
			return true;
		case "z":
			handlers.undo();
			return true;
		default:
			return false;
	}
}

export function useFeedbackShortcuts(args: {
	enabled: boolean;
	stale: boolean;
	issuing: boolean;
	selected: Report | undefined;
	searchInputRef: RefObject<HTMLInputElement | null>;
	readerRef: RefObject<HTMLDivElement | null>;
	scheduleRefocus: (target: "list" | "reader" | null) => void;
	move: (by: number) => string | null;
	decide: (report: Report, to: Status) => void;
	onToggleHelp: () => void;
	onCreateIssue: (report: Report) => void;
	onUndo: () => void;
}) {
	const {
		enabled,
		stale,
		issuing,
		selected,
		searchInputRef,
		readerRef,
		scheduleRefocus,
		move,
		decide,
		onToggleHelp,
		onCreateIssue,
		onUndo,
	} = args;

	useEffect(() => {
		if (!enabled) {
			return;
		}
		const step = (by: number) => {
			scheduleRefocus("reader");
			if (!move(by)) {
				scheduleRefocus(null);
			}
		};
		const onKey = (event: KeyboardEvent) => {
			// Shortcuts are for the two-pane layout, which shows them and the
			// switch that turns them off. Below it, keys mean what they usually do.
			if (
				!window.matchMedia(WIDE).matches ||
				event.metaKey ||
				event.ctrlKey ||
				event.altKey ||
				event.defaultPrevented
			) {
				return;
			}
			const target = event.target;
			if (isInteractiveTarget(target, event.key)) {
				return;
			}
			// With nothing focused, arrows read on through the open report.
			if (
				target === document.body &&
				(event.key === "ArrowDown" || event.key === "ArrowUp")
			) {
				readerRef.current?.scrollBy({
					top: event.key === "ArrowDown" ? 96 : -96,
				});
				return;
			}
			// Caps Lock shouldn't turn shortcuts off.
			const key =
				event.key.length === 1 ? event.key.toLowerCase() : event.key;
			// A held J or K keeps moving. A held decision would run on through
			// the reports after this one, past what undo can take back.
			if (event.repeat && key !== "j" && key !== "k") {
				return;
			}
			const current = stale || issuing ? undefined : selected;
			const handled = runShortcutAction(key, {
				focusSearch: () => searchInputRef.current?.focus(),
				toggleHelp: onToggleHelp,
				step,
				triage: () => {
					if (current?.status === "open") {
						decide(current, "triaged");
					}
				},
				resolve: () => {
					if (current && current.status !== "resolved") {
						decide(current, "resolved");
					}
				},
				reopen: () => {
					if (current && current.status !== "open") {
						decide(current, "open");
					}
				},
				createIssue: () => {
					if (current && !current.issueFingerprint) {
						onCreateIssue(current);
					}
				},
				undo: onUndo,
			});
			if (handled) {
				event.preventDefault();
			}
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [
		decide,
		enabled,
		issuing,
		move,
		onCreateIssue,
		onToggleHelp,
		onUndo,
		readerRef,
		scheduleRefocus,
		searchInputRef,
		selected,
		stale,
	]);
}
