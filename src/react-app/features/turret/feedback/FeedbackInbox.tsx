import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { RotateCcw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { PAGE_SIZE } from "@/contracts/pagination";
import { turretFeedbackStatusSchema } from "@/contracts/turret";
import { plural } from "../../../ui/format";
import { turretFeedbackQueryOptions } from "../queries";
import {
	FeedbackEmptyState,
	FeedbackHeader,
	FeedbackSkeleton,
} from "./FeedbackInboxChrome";
import { FeedbackToasts, InboxMessage } from "./FeedbackOverlays";
import { FeedbackTwoPaneView } from "./FeedbackTwoPaneView";
import {
	INBOX,
	NO_REPORTS,
	WIDE,
	readShortcuts,
	statusLabels,
} from "./feedbackTypes";
import type { InboxSearch, Report } from "./feedbackTypes";
import { useFeedbackDecisions } from "./useFeedbackDecisions";
import { useFeedbackShortcuts } from "./useFeedbackShortcuts";
import { usePaneScrollAndFocus } from "./usePaneScrollAndFocus";

export type { InboxSearch };

function resolveSelectedReport(args: {
	reports: Array<Report>;
	openId: string | undefined;
	lastRead: string | undefined;
}): Report | undefined {
	if (args.openId) {
		return args.reports.find((report) => report.id === args.openId);
	}
	return (
		args.reports.find((report) => report.id === args.lastRead) ??
		args.reports[0]
	);
}

function useSearchDraft(
	queryValue: string,
	go: (change: Partial<InboxSearch>, replace?: boolean) => void
) {
	const [draft, setDraft] = useState(queryValue);
	const searchInputRef = useRef<HTMLInputElement>(null);
	const [searched, setSearched] = useState(queryValue);
	if (queryValue !== searched) {
		setSearched(queryValue);
		setDraft(queryValue);
	}
	// Searches as typing pauses. Started by the typing, not by a change in the
	// URL: leaving this page changes that too, and must not bring anyone back.
	const typingRef = useRef<ReturnType<typeof setTimeout>>(undefined);
	useEffect(() => () => clearTimeout(typingRef.current), []);
	const type = (value: string) => {
		setDraft(value);
		clearTimeout(typingRef.current);
		typingRef.current = setTimeout(
			() => go({ q: value, offset: 0, id: undefined }, true),
			200
		);
	};
	return { draft, searchInputRef, type };
}

function useInboxNavigationEffects(args: {
	search: InboxSearch;
	selectedId: string | undefined;
	stale: boolean;
	reportsEmpty: boolean;
	isSuccess: boolean;
	found: Report | undefined;
	go: (change: Partial<InboxSearch>, replace?: boolean) => void;
}) {
	const { search, selectedId, stale, reportsEmpty, isSuccess, found, go } =
		args;
	// Two panes always show a report. It's pinned in the URL so one arriving
	// later doesn't swap it out from under a decision.
	useEffect(() => {
		if (
			!search.id &&
			selectedId &&
			!stale &&
			window.matchMedia(WIDE).matches
		) {
			go({ id: selectedId }, true);
		}
	}, [go, search.id, selectedId, stale]);

	useEffect(() => {
		if (found && found.id === search.id && found.status !== search.status) {
			go(
				{ status: found.status, kind: undefined, q: "", offset: 0 },
				true
			);
		}
	}, [found, go, search.id, search.status]);

	// Deciding the last rows of a later page leaves nothing to show there.
	const emptied = reportsEmpty && !stale && isSuccess;
	useEffect(() => {
		if (emptied && search.offset > 0) {
			go({ offset: Math.max(0, search.offset - PAGE_SIZE) }, true);
		}
	}, [emptied, go, search.offset]);
}

function useSelectionState(
	reports: Array<Report>,
	searchId: string | undefined
) {
	// The last report read stays marked in the list, so Back keeps the place.
	const [lastRead, setLastRead] = useState(searchId);
	if (searchId && searchId !== lastRead) {
		setLastRead(searchId);
	}
	// A decision opens the next report at once; the URL catches up a moment later.
	const [moving, setMoving] = useState<{ from: string; to?: string } | null>(
		null
	);
	if (moving && moving.from !== searchId) {
		setMoving(null);
	}
	const openId = moving && moving.from === searchId ? moving.to : searchId;
	const selected = resolveSelectedReport({ reports, openId, lastRead });
	return {
		lastRead,
		setMoving,
		selected,
		selectedId: selected?.id,
		selectedIndex: selected ? reports.indexOf(selected) : -1,
	};
}

function FeedbackInboxBody(props: {
	isPending: boolean;
	isError: boolean;
	hasData: boolean;
	reports: Array<Report>;
	search: InboxSearch;
	counts: Record<"open" | "triaged" | "resolved", number> | undefined;
	onRetry: () => void;
	onGo: (change: Partial<InboxSearch>, replace?: boolean) => void;
	panesRef: React.Ref<HTMLDivElement>;
	twoPaneProps: Omit<
		React.ComponentProps<typeof FeedbackTwoPaneView>,
		"panesRef" | "reports" | "search" | "counts" | "isError"
	>;
}) {
	if (props.isPending) {
		return <FeedbackSkeleton panesRef={props.panesRef} />;
	}
	if (props.isError && !props.hasData) {
		return (
			<InboxMessage
				alert
				icon={RotateCcw}
				title="Couldn't load feedback."
				action={
					<Button variant="outline" onClick={props.onRetry}>
						Try again
					</Button>
				}
			/>
		);
	}
	if (!props.reports.length && !props.search.id) {
		const filtered = Boolean(props.search.kind || props.search.q.trim());
		const matchesElsewhere = turretFeedbackStatusSchema.options.find(
			(status) => status !== props.search.status && props.counts?.[status]
		);
		return (
			<FeedbackEmptyState
				status={props.search.status}
				filtered={filtered}
				counts={props.counts}
				matchesElsewhere={matchesElsewhere}
				onGo={props.onGo}
			/>
		);
	}
	return (
		<FeedbackTwoPaneView
			panesRef={props.panesRef}
			reports={props.reports}
			search={props.search}
			counts={props.counts}
			isError={props.isError}
			{...props.twoPaneProps}
		/>
	);
}

// Everyone's feedback in one place: what's new, read in full, decided with a
// key, and on to the next. The filters and the open report live in the URL, so
// a report can be linked to and Back works. Decisions show at once and are
// undone the same way; the server catches up behind them.
export function FeedbackInbox({ search }: { search: InboxSearch }) {
	const navigate = useNavigate();
	const router = useRouter();
	const go = useCallback(
		(change: Partial<InboxSearch>, replace = false) => {
			// Something finishing late mustn't bring back someone who has left.
			if (!router.latestLocation.pathname.endsWith("/turret/feedback")) {
				return;
			}
			void navigate({
				from: "/ts_admin/turret/feedback/",
				to: INBOX,
				search: (previous: InboxSearch) => ({ ...previous, ...change }),
				replace,
			});
		},
		[navigate, router]
	);

	// Everything retained, not a recent window: a report still waiting for an
	// answer doesn't stop waiting. No end time, so new reports arrive.
	const list = turretFeedbackQueryOptions({
		status: search.status,
		kind: search.kind,
		q: search.q.trim() || undefined,
		from: 0,
		limit: PAGE_SIZE,
		offset: search.offset,
	});
	const query = useQuery({
		...list,
		placeholderData: keepPreviousData,
		refetchInterval: 60_000,
	});
	const stale = query.isPlaceholderData;
	const reports = query.data?.feedback ?? NO_REPORTS;
	const counts = query.data?.counts;
	const { lastRead, setMoving, selected, selectedId, selectedIndex } =
		useSelectionState(reports, search.id);
	const reading = Boolean(search.id);

	const { draft, searchInputRef, type } = useSearchDraft(search.q, go);
	const paneRefs = usePaneScrollAndFocus({
		selectedId,
		pageOpen: search.id,
		lastRead,
		reading,
	});
	const decisions = useFeedbackDecisions({
		search,
		listKey: list.queryKey,
		reports,
		stale,
		go,
		setMoving,
		scheduleRefocus: paneRefs.scheduleRefocus,
		focusOrigin: paneRefs.focusOrigin,
		focusReader: paneRefs.focusReader,
	});

	// A link to a report in another status opens it there. A report that left
	// this view because of a decision being saved here isn't that.
	const located = useQuery({
		...turretFeedbackQueryOptions({
			id: search.id,
			from: 0,
			limit: 1,
			offset: 0,
		}),
		enabled:
			Boolean(search.id) &&
			query.isSuccess &&
			!stale &&
			!selected &&
			!decisions.deciding,
	});
	useInboxNavigationEffects({
		search,
		selectedId,
		stale,
		reportsEmpty: !reports.length,
		isSuccess: query.isSuccess,
		found: located.data?.feedback[0],
		go,
	});

	// Where J and K move from: ahead of the URL, which updates a moment after
	// each press, so a held key keeps moving.
	const cursorRef = useRef(selectedId);
	useEffect(() => {
		cursorRef.current = selectedId;
	}, [selectedId]);
	const move = useCallback(
		(by: number) => {
			const index = reports.findIndex(
				({ id }) => id === cursorRef.current
			);
			const next = reports[index + by];
			if (!next) {
				return null;
			}
			cursorRef.current = next.id;
			decisions.setFailure(undefined);
			go({ id: next.id }, true);
			return next.id;
		},
		[decisions, go, reports]
	);

	const [shortcuts, setShortcuts] = useState(readShortcuts);
	const [help, setHelp] = useState(false);
	const toggleHelp = useCallback(() => setHelp((open) => !open), [setHelp]);
	useFeedbackShortcuts({
		enabled: shortcuts,
		stale,
		issuing: decisions.issuePending,
		selected,
		searchInputRef,
		readerRef: paneRefs.readerRef,
		scheduleRefocus: paneRefs.scheduleRefocus,
		move,
		decide: decisions.decide,
		onToggleHelp: toggleHelp,
		onCreateIssue: decisions.createIssue,
		onUndo: decisions.undoLast,
	});

	return (
		<section className="space-y-4">
			<FeedbackHeader
				headingRef={paneRefs.headingRef}
				searchInputRef={searchInputRef}
				reading={reading}
				search={search}
				counts={counts}
				draft={draft}
				onType={type}
				onGo={go}
			/>
			<FeedbackInboxBody
				isPending={query.isPending}
				isError={query.isError}
				hasData={Boolean(query.data)}
				reports={reports}
				search={search}
				counts={counts}
				onRetry={() => void query.refetch()}
				onGo={go}
				panesRef={paneRefs.panesRef}
				twoPaneProps={{
					listRef: paneRefs.listRef,
					articleRef: paneRefs.articleRef,
					readerRef: paneRefs.readerRef,
					selected,
					selectedId,
					selectedIndex,
					lastRead,
					reading,
					stale,
					issuePending: decisions.issuePending,
					issueFeedbackId: decisions.issueVariables?.feedbackId,
					issueErrorMessage: decisions.issueError?.message,
					failure: decisions.failure,
					decided: Boolean(decisions.done),
					looking: located.isFetching,
					shortcuts,
					helpOpen: help,
					onHelpOpenChange: setHelp,
					onShortcutsChange: setShortcuts,
					onSetCursor: (id) => {
						cursorRef.current = id;
					},
					onMove: move,
					onFocusRow: paneRefs.focusRow,
					onPage: (offset) => go({ offset, id: undefined }),
					onNeighbor: () => paneRefs.scheduleRefocus("reader"),
					onRead: paneRefs.recordReadPosition,
					onDecide: decisions.decide,
					onCreateIssue: decisions.createIssue,
				}}
			/>
			<p aria-live="polite" className="sr-only">
				{counts && !stale
					? plural(
							counts[search.status],
							`${statusLabels[search.status].toLowerCase()} report`
						)
					: ""}
			</p>
			<FeedbackToasts
				creatingIssue={
					decisions.issuePending &&
					decisions.issueVariables?.action === "promote"
				}
				issued={decisions.issued}
				done={decisions.done}
				shortcuts={shortcuts}
				onHoldChange={decisions.setToastHeld}
				onUndoIssue={decisions.undoIssue}
				onDismissIssued={() => {
					decisions.setIssued(null);
					paneRefs.focusReader();
				}}
				onUndoDone={decisions.undo}
				onDismissDone={() => {
					decisions.setDone(null);
					paneRefs.focusReader();
				}}
			/>
		</section>
	);
}
