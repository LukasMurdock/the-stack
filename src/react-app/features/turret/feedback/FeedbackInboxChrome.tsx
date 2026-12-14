import { Link } from "@tanstack/react-router";
import {
	CheckCheck,
	FolderSearch,
	Link2,
	MessageSquare,
	Search,
} from "lucide-react";
import type { Ref } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import {
	turretFeedbackKindSchema,
	turretFeedbackStatusSchema,
} from "@/contracts/turret";
import { cn } from "@/lib/utils";
import { tabActiveProps, tabLinkClass } from "../../../components/nav-items";
import { formatAgo, plural } from "../../../ui/format";
import { toneClasses } from "../../../ui/tone";
import { InboxMessage } from "./FeedbackOverlays";
import { INBOX, kinds, reporterOf, statusLabels } from "./feedbackTypes";
import type { InboxSearch, Kind, Report, Status } from "./feedbackTypes";
import { reportArea, reporterName, reportSummary } from "./report";

type StatusCounts = Record<Status, number> | undefined;

export function FeedbackHeader(props: {
	headingRef: Ref<HTMLHeadingElement>;
	searchInputRef: Ref<HTMLInputElement>;
	reading: boolean;
	search: InboxSearch;
	counts: StatusCounts;
	draft: string;
	onType: (value: string) => void;
	onGo: (change: Partial<InboxSearch>, replace?: boolean) => void;
}) {
	return (
		<div
			className={cn(
				"flex flex-wrap items-end gap-x-6 gap-y-3 lg:border-b",
				props.reading && "hidden lg:flex"
			)}
		>
			<h1
				ref={props.headingRef}
				tabIndex={-1}
				className="text-2xl font-semibold tracking-tight outline-none max-lg:sr-only lg:pb-2"
			>
				Feedback
			</h1>
			<nav
				aria-label="Status"
				className="flex w-full gap-1 border-b text-sm lg:-mb-px lg:w-auto lg:border-b-0"
			>
				{turretFeedbackStatusSchema.options.map((status) => {
					const current = props.search.status === status;
					return (
						<Link
							key={status}
							to={INBOX}
							search={{
								...props.search,
								status,
								offset: 0,
								id: undefined,
							}}
							aria-current={current ? "page" : undefined}
							className={cn(
								tabLinkClass,
								"-mb-px gap-2 px-3",
								current && tabActiveProps.className
							)}
						>
							{statusLabels[status]}
							<span
								className={cn(
									"inline-flex h-5 min-w-6 items-center justify-center rounded-full px-1.5 text-xs font-medium tabular-nums",
									status === "open" && props.counts?.open
										? toneClasses.pill.waiting
										: toneClasses.pill.neutral,
									!props.counts && "invisible"
								)}
							>
								{props.counts?.[status]}
							</span>
						</Link>
					);
				})}
			</nav>
			<div className="flex w-full min-w-0 items-center gap-2 lg:mb-1 lg:ml-auto lg:w-auto">
				<div className="relative min-w-0 flex-1 lg:w-64 lg:flex-none">
					<Search
						aria-hidden
						className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
					/>
					<Input
						ref={props.searchInputRef}
						type="search"
						aria-label="Search by message, person or page"
						placeholder="Search feedback"
						value={props.draft}
						onChange={(event) => props.onType(event.target.value)}
						onKeyDown={(event) => {
							if (event.key === "Escape") {
								event.currentTarget.blur();
							}
						}}
						className="h-11 pl-9 lg:h-9"
					/>
				</div>
				<Select
					value={props.search.kind ?? "all"}
					onValueChange={(value) => {
						const kind = turretFeedbackKindSchema.safeParse(value);
						props.onGo({
							kind: kind.success ? kind.data : undefined,
							offset: 0,
							id: undefined,
						});
					}}
				>
					<SelectTrigger
						aria-label="Kind"
						className="h-11! w-32 shrink-0 lg:h-9!"
					>
						<SelectValue>
							{(value: string) => {
								const kind =
									turretFeedbackKindSchema.safeParse(value);
								return kind.success
									? kinds[kind.data].label
									: "All kinds";
							}}
						</SelectValue>
					</SelectTrigger>
					<SelectContent>
						<SelectItem value="all">All kinds</SelectItem>
						{turretFeedbackKindSchema.options.map((kind) => (
							<SelectItem key={kind} value={kind}>
								{kinds[kind].label}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
			</div>
		</div>
	);
}

export function FeedbackSkeleton({
	panesRef,
}: {
	panesRef: Ref<HTMLDivElement>;
}) {
	return (
		<div
			ref={panesRef}
			role="status"
			aria-busy
			aria-label="Loading feedback"
			className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:h-(--panes-height) lg:grid-cols-[minmax(20rem,24rem)_minmax(0,1fr)]"
		>
			<div className="space-y-2">
				{Array.from({ length: 5 }, (_, index) => (
					<div key={index} className="flex gap-3 p-3">
						<Skeleton className="size-8 shrink-0 rounded-full" />
						<div className="flex-1 space-y-2">
							<Skeleton className="h-4 w-3/4" />
							<Skeleton className="h-4 w-full" />
							<Skeleton className="h-3 w-1/2" />
						</div>
					</div>
				))}
			</div>
			<div className="hidden flex-col rounded-xl border bg-card lg:flex">
				<div className="space-y-3 border-b px-6 pt-5 pb-4">
					<div className="flex gap-3">
						<Skeleton className="size-10 shrink-0 rounded-full" />
						<div className="flex-1 space-y-2">
							<Skeleton className="h-4 w-48" />
							<Skeleton className="h-4 w-64" />
						</div>
					</div>
					<Skeleton className="h-8 w-72" />
				</div>
				<div className="flex-1 space-y-3 p-6">
					<Skeleton className="h-4 w-full max-w-prose" />
					<Skeleton className="h-4 w-full max-w-prose" />
					<Skeleton className="h-4 w-2/3 max-w-prose" />
				</div>
				<div className="flex gap-2 border-t px-6 py-3">
					<Skeleton className="h-9 w-32 rounded-full" />
					<Skeleton className="h-9 w-24 rounded-full" />
				</div>
			</div>
		</div>
	);
}

function emptyDetailForStatus(status: Status): string {
	if (status === "open") {
		return "New reports show up here.";
	}
	if (status === "triaged") {
		return "Reports you triage show up here.";
	}
	return "Reports you resolve show up here.";
}

export function FeedbackEmptyState(props: {
	status: Status;
	filtered: boolean;
	counts: StatusCounts;
	matchesElsewhere: Status | undefined;
	onGo: (change: Partial<InboxSearch>, replace?: boolean) => void;
}) {
	if (props.filtered) {
		const other = props.matchesElsewhere;
		return (
			<InboxMessage
				icon={FolderSearch}
				title={`No ${statusLabels[props.status].toLowerCase()} feedback matches.`}
				detail={
					other
						? `${plural(props.counts?.[other] ?? 0, "match")} in ${statusLabels[other]}.`
						: "Try other words, or clear the filters."
				}
				action={
					other ? (
						<Button
							variant="outline"
							onClick={() =>
								props.onGo({ status: other, offset: 0 })
							}
						>
							Look in {statusLabels[other]}
						</Button>
					) : (
						<Button
							variant="outline"
							onClick={() =>
								props.onGo({
									kind: undefined,
									q: "",
									offset: 0,
								})
							}
						>
							Clear filters
						</Button>
					)
				}
			/>
		);
	}
	return (
		<InboxMessage
			icon={props.status === "open" ? CheckCheck : MessageSquare}
			title={
				props.status === "open"
					? "No new feedback."
					: `No ${statusLabels[props.status].toLowerCase()} feedback.`
			}
			detail={emptyDetailForStatus(props.status)}
		/>
	);
}

function KindIcon({ kind, onMuted }: { kind: Kind; onMuted: boolean }) {
	const { label, icon: Icon, tone } = kinds[kind];
	return (
		<span
			title={label}
			className={cn(
				"flex size-8 shrink-0 items-center justify-center rounded-full",
				toneClasses.pill[tone],
				// The neutral circle would vanish into a selected row.
				onMuted && tone === "neutral" && "bg-background"
			)}
		>
			<Icon aria-hidden className="size-4" />
			<span className="sr-only">{label}</span>
		</span>
	);
}

export function ReportRow({
	report,
	selected,
	marked,
	search,
}: {
	report: Report;
	selected: boolean;
	// Read last, and so marked at every width. A report selected only because
	// it's first shows in the pane beside the list, so only wide screens mark it.
	marked: boolean;
	search: InboxSearch;
}) {
	const { headline, preview } = reportSummary(report.message);
	const area = reportArea(report.url);
	const reporter = reporterOf(report);
	// Muted text on the selected row's muted surface would fall below 4.5:1.
	const quiet = cn(
		"text-muted-foreground",
		selected && "lg:text-foreground/75",
		marked && "text-foreground/75"
	);
	return (
		<Link
			to={INBOX}
			search={{ ...search, id: report.id }}
			replace={Boolean(search.id)}
			resetScroll={false}
			data-report={report.id}
			aria-current={selected ? "true" : undefined}
			className={cn(
				"flex gap-3 rounded-lg border border-transparent p-3 transition-colors outline-none hover:bg-muted/70 focus-visible:ring-2 focus-visible:ring-ring",
				selected && "lg:border-border lg:bg-muted",
				marked && "border-border bg-muted"
			)}
		>
			<KindIcon kind={report.kind} onMuted={selected || marked} />
			<span className="min-w-0 flex-1">
				<span className="line-clamp-2 text-sm font-medium">
					{headline}
				</span>
				{preview && (
					<span className={cn("mt-0.5 line-clamp-2 text-sm", quiet)}>
						{preview}
					</span>
				)}
				<span
					className={cn(
						"mt-1 flex min-w-0 items-center gap-1.5 text-xs",
						quiet
					)}
				>
					<span className="truncate" title={reporter}>
						{reporterName(reporter)}
					</span>
					{area && (
						<>
							<span aria-hidden>·</span>
							<span className="shrink-0">{area}</span>
						</>
					)}
					<span aria-hidden>·</span>
					<time
						className="shrink-0 tabular-nums"
						dateTime={new Date(report.ts).toISOString()}
					>
						{formatAgo(report.ts)}
					</time>
					{report.issueFingerprint && (
						<span className="flex shrink-0 items-center gap-1.5">
							<span aria-hidden>·</span>
							<Link2 aria-hidden className="ml-0.5 size-3" />
							Issue
						</span>
					)}
				</span>
			</span>
		</Link>
	);
}
