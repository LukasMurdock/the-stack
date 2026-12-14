import type { Ref } from "react";
import { cn } from "@/lib/utils";
import { Pagination } from "../../../ui/Pagination";
import { ReportRow } from "./FeedbackInboxChrome";
import { NotInView, ShortcutsHelp } from "./FeedbackOverlays";
import { ReportPane } from "./FeedbackReportPane";
import { statusLabels, writeShortcuts } from "./feedbackTypes";
import type { InboxSearch, Report, Status } from "./feedbackTypes";
import { reportIdFromTarget } from "./useFeedbackShortcuts";

function selectedReportError(args: {
	selectedId: string;
	failure: { id: string; message: string } | undefined;
	issueFeedbackId: string | undefined;
	issueErrorMessage: string | undefined;
}): string | undefined {
	if (args.failure?.id === args.selectedId) {
		return args.failure.message;
	}
	if (args.issueFeedbackId === args.selectedId) {
		return args.issueErrorMessage;
	}
	return undefined;
}

export function FeedbackTwoPaneView(props: {
	panesRef: Ref<HTMLDivElement>;
	listRef: Ref<HTMLUListElement>;
	articleRef: Ref<HTMLElement>;
	readerRef: Ref<HTMLDivElement>;
	search: InboxSearch;
	reports: Array<Report>;
	counts: Record<Status, number> | undefined;
	selected: Report | undefined;
	selectedId: string | undefined;
	selectedIndex: number;
	lastRead: string | undefined;
	reading: boolean;
	stale: boolean;
	isError: boolean;
	issuePending: boolean;
	issueFeedbackId: string | undefined;
	issueErrorMessage: string | undefined;
	failure: { id: string; message: string } | undefined;
	decided: boolean;
	looking: boolean;
	shortcuts: boolean;
	helpOpen: boolean;
	onHelpOpenChange: (open: boolean) => void;
	onShortcutsChange: (enabled: boolean) => void;
	onSetCursor: (id: string) => void;
	onMove: (by: number) => string | null;
	onFocusRow: (id: string) => void;
	onPage: (offset: number) => void;
	onNeighbor: () => void;
	onRead: (id: string, top: number) => void;
	onDecide: (report: Report, to: Status) => void;
	onCreateIssue: (report: Report) => void;
}) {
	const { selected, reports, search, counts, selectedIndex } = props;
	return (
		<div
			ref={props.panesRef}
			className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:h-(--panes-height) lg:grid-cols-[minmax(20rem,24rem)_minmax(0,1fr)]"
		>
			<div
				aria-busy={props.stale}
				className={cn(
					"flex min-h-0 flex-col transition-opacity",
					props.reading && "hidden lg:flex",
					props.stale && "opacity-50"
				)}
			>
				{props.isError && (
					<p
						role="status"
						className="px-3 pb-2 text-xs text-muted-foreground"
					>
						Couldn&apos;t refresh. This is the last list loaded.
					</p>
				)}
				<ul
					ref={props.listRef}
					aria-label={`${statusLabels[search.status]} feedback`}
					onKeyDown={(event) => {
						if (
							event.key !== "ArrowDown" &&
							event.key !== "ArrowUp"
						) {
							return;
						}
						event.preventDefault();
						// From the row with focus, which Tab can put
						// anywhere, not the report that's open.
						const focusedReportId = reportIdFromTarget(
							event.target
						);
						if (focusedReportId) {
							props.onSetCursor(focusedReportId);
						}
						const id = props.onMove(
							event.key === "ArrowDown" ? 1 : -1
						);
						if (id) {
							props.onFocusRow(id);
						}
					}}
					className="-mx-1 -my-0.5 min-h-0 flex-1 space-y-0.5 overflow-y-auto px-1 py-0.5"
				>
					{reports.map((report) => (
						<li key={report.id}>
							<ReportRow
								report={report}
								selected={report.id === props.selectedId}
								marked={report.id === props.lastRead}
								search={search}
							/>
						</li>
					))}
				</ul>
				<div className="pt-2 empty:hidden">
					<Pagination
						page={
							counts && {
								offset: search.offset,
								total: counts[search.status],
							}
						}
						onPage={props.onPage}
					/>
				</div>
			</div>
			<div
				className={cn(
					"min-h-0 min-w-0",
					!props.reading && "hidden lg:block"
				)}
			>
				{selected ? (
					<ReportPane
						key={selected.id}
						ref={props.articleRef}
						readerRef={props.readerRef}
						position={{
							at: selectedIndex + 1 + search.offset,
							of: counts?.[search.status] ?? reports.length,
							previous: reports[selectedIndex - 1]?.id,
							next: reports[selectedIndex + 1]?.id,
						}}
						onNeighbor={props.onNeighbor}
						onRead={(top) => props.onRead(selected.id, top)}
						report={selected}
						search={search}
						busy={props.issuePending || props.stale}
						error={selectedReportError({
							selectedId: selected.id,
							failure: props.failure,
							issueFeedbackId: props.issueFeedbackId,
							issueErrorMessage: props.issueErrorMessage,
						})}
						hints={props.shortcuts}
						help={
							<ShortcutsHelp
								open={props.helpOpen}
								onOpenChange={props.onHelpOpenChange}
								enabled={props.shortcuts}
								onEnabledChange={(enabled) => {
									props.onShortcutsChange(enabled);
									writeShortcuts(enabled);
								}}
							/>
						}
						onDecide={props.onDecide}
						onCreateIssue={props.onCreateIssue}
					/>
				) : (
					<NotInView
						search={search}
						decided={props.decided}
						looking={props.looking}
					/>
				)}
			</div>
		</div>
	);
}
