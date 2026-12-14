import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { WIDE } from "./feedbackTypes";

export function usePaneScrollAndFocus(args: {
	selectedId: string | undefined;
	pageOpen: string | undefined;
	lastRead: string | undefined;
	reading: boolean;
}) {
	const { selectedId, pageOpen, lastRead, reading } = args;
	const refocusRef = useRef<"list" | "reader" | null>(null);
	const headingRef = useRef<HTMLHeadingElement>(null);
	const articleRef = useRef<HTMLElement>(null);
	const listRef = useRef<HTMLUListElement>(null);
	const readerRef = useRef<HTMLDivElement>(null);
	const panesRef = useRef<HTMLDivElement>(null);
	const readToRef = useRef(new Map<string, number>());

	const row = useCallback(
		(id: string) =>
			listRef.current?.querySelector<HTMLElement>(
				`[data-report="${CSS.escape(id)}"]`
			),
		[]
	);

	const focusOrigin = useCallback(() => {
		if (listRef.current?.contains(document.activeElement)) {
			return "list";
		}
		if (articleRef.current?.contains(document.activeElement)) {
			return "reader";
		}
		return null;
	}, []);

	const scheduleRefocus = useCallback((target: "list" | "reader" | null) => {
		refocusRef.current = target;
	}, []);

	const recordReadPosition = useCallback((id: string, top: number) => {
		readToRef.current.set(id, top);
	}, []);

	const focusRow = useCallback(
		(id: string) => {
			row(id)?.focus();
		},
		[row]
	);

	// The selected row already shows where a shortcut landed, so the reader
	// skips its focus ring until focus leaves and comes back by Tab.
	const focusReader = useCallback(() => {
		const element = readerRef.current;
		if (!element) {
			return;
		}
		element.dataset.quiet = "";
		element.focus({ preventScroll: true });
		element.addEventListener("blur", () => delete element.dataset.quiet, {
			once: true,
		});
	}, []);

	useLayoutEffect(() => {
		if (!selectedId) {
			return;
		}
		const top = readToRef.current.get(selectedId) ?? 0;
		if (window.matchMedia(WIDE).matches) {
			if (readerRef.current) {
				readerRef.current.scrollTop = top;
			}
		} else if (pageOpen) {
			window.scrollTo(0, top);
		}
	}, [pageOpen, selectedId]);

	// Below the two-pane layout the page itself scrolls as a report is read.
	useEffect(() => {
		if (!pageOpen) {
			return;
		}
		const save = () => {
			if (!window.matchMedia(WIDE).matches) {
				readToRef.current.set(pageOpen, window.scrollY);
			}
		};
		window.addEventListener("scroll", save, { passive: true });
		return () => window.removeEventListener("scroll", save);
	}, [pageOpen]);

	useEffect(() => {
		if (selectedId) {
			row(selectedId)?.scrollIntoView({ block: "nearest" });
		}
		const from = refocusRef.current;
		refocusRef.current = null;
		if (!from) {
			return;
		}
		if (!selectedId) {
			headingRef.current?.focus({ preventScroll: true });
		} else if (from === "list") {
			row(selectedId)?.focus({ preventScroll: true });
		} else {
			focusReader();
		}
	}, [focusReader, row, selectedId]);

	// A phone shows the list or a report, so focus crosses with the view, and
	// coming back finds the report just read.
	const wasReadingRef = useRef(reading);
	useEffect(() => {
		if (wasReadingRef.current === reading) {
			return;
		}
		wasReadingRef.current = reading;
		if (window.matchMedia(WIDE).matches) {
			return;
		}
		if (reading) {
			readerRef.current?.focus({ preventScroll: true });
		} else if (lastRead) {
			const back = row(lastRead);
			back?.scrollIntoView({ block: "center" });
			back?.focus({ preventScroll: true });
		}
	}, [lastRead, reading, row]);

	// On wide screens the panes fill what's left of the window and scroll on
	// their own, whatever notices sit above them.
	useLayoutEffect(() => {
		const element = panesRef.current;
		if (!element) {
			return;
		}
		const fit = () =>
			element.style.setProperty(
				"--panes-height",
				`${Math.max(480, window.innerHeight - element.getBoundingClientRect().top - window.scrollY - 16)}px`
			);
		fit();
		window.addEventListener("resize", fit);
		return () => window.removeEventListener("resize", fit);
	});

	return {
		headingRef,
		articleRef,
		listRef,
		readerRef,
		panesRef,
		focusOrigin,
		focusReader,
		focusRow,
		scheduleRefocus,
		recordReadPosition,
	};
}
