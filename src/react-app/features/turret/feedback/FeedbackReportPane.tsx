import { Link } from "@tanstack/react-router";
import {
	ArrowLeft,
	ChevronDown,
	ChevronUp,
	ExternalLink,
	Link2,
	Mail,
	PlayCircle,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type { ComponentProps, ReactNode, Ref } from "react";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { cn } from "@/lib/utils";
import { appName } from "../../../components/nav-items";
import { StatusPill } from "../../../ui/StatusPill";
import { formatAgo, formatDateTime } from "../../../ui/format";
import { toneClasses } from "../../../ui/tone";
import { REPLAY_LEAD_MS } from "../investigation/timeline";
import {
	INBOX,
	focusRing,
	kinds,
	reporterOf,
	statusLabels,
	statusTones,
} from "./feedbackTypes";
import type { InboxSearch, Report, Status } from "./feedbackTypes";
import {
	linkParts,
	messageBlocks,
	reportArea,
	reporterInitials,
	reporterName,
	reportPath,
	reportSummary,
	webUrl,
} from "./report";

export function Key({ className, ...props }: ComponentProps<typeof Kbd>) {
	return (
		<Kbd aria-hidden className={cn("font-mono", className)} {...props} />
	);
}

// An address that breaks after its @ when it has to, not mid-word.
function Address({ value }: { value: string }) {
	const at = value.indexOf("@");
	if (at < 0) {
		return value;
	}
	return (
		<>
			{value.slice(0, at)}
			<wbr />
			{value.slice(at)}
		</>
	);
}

// The report before or after this one, on a phone where the list isn't beside
// it. Unavailable at either end, but still there, so the buttons don't shift.
function Neighbor({
	label,
	icon: Icon,
	search,
	id,
	onOpen,
}: {
	label: string;
	icon: LucideIcon;
	search: InboxSearch;
	id?: string;
	onOpen: () => void;
}) {
	if (!id) {
		return (
			<span
				aria-hidden
				className="flex size-11 items-center justify-center text-muted-foreground/40"
			>
				<Icon className="size-5" />
			</span>
		);
	}
	return (
		<Link
			to={INBOX}
			search={{ ...search, id }}
			replace
			resetScroll={false}
			aria-label={label}
			onClick={onOpen}
			className={cn(
				"flex size-11 items-center justify-center hover:bg-muted",
				focusRing
			)}
		>
			<Icon aria-hidden className="size-5" />
		</Link>
	);
}

// A report as its author structured it, at a width that reads well.
function Message({ text }: { text: string }) {
	return (
		<div className="max-w-prose space-y-3 text-base leading-relaxed wrap-anywhere">
			{messageBlocks(text).map((block, index) => {
				if (block.kind === "heading") {
					return (
						<h3
							key={index}
							className="pt-2 font-semibold first:pt-0"
						>
							<Linked text={block.text} />
						</h3>
					);
				}
				if (block.kind === "list") {
					return (
						<ul key={index} className="list-disc space-y-1 pl-5">
							{block.items.map((item, at) => (
								<li key={at}>
									<Linked text={item} />
								</li>
							))}
						</ul>
					);
				}
				return (
					<p key={index} className="whitespace-pre-line">
						<Linked text={block.text} />
					</p>
				);
			})}
		</div>
	);
}

function Linked({ text }: { text: string }) {
	return linkParts(text).map((part, index) =>
		"href" in part ? (
			<a
				key={index}
				href={part.href}
				target="_blank"
				rel="noreferrer noopener"
				className={cn(
					"underline underline-offset-2 hover:text-muted-foreground",
					focusRing
				)}
			>
				{part.text}
				<span className="sr-only"> (opens in a new tab)</span>
			</a>
		) : (
			<span key={index}>{part.text}</span>
		)
	);
}

export function ReportPane({
	ref,
	readerRef,
	position,
	onNeighbor,
	onRead,
	report,
	search,
	busy,
	error,
	hints,
	help,
	onDecide,
	onCreateIssue,
}: {
	ref: Ref<HTMLElement>;
	readerRef: Ref<HTMLDivElement>;
	position?: {
		at: number;
		of: number;
		previous?: string;
		next?: string;
	};
	onNeighbor: () => void;
	onRead: (top: number) => void;
	report: Report;
	search: InboxSearch;
	busy: boolean;
	error?: string;
	hints: boolean;
	help: ReactNode;
	onDecide: (report: Report, to: Status) => void;
	onCreateIssue: (report: Report) => void;
}) {
	const reporter = reporterOf(report);
	const kind = kinds[report.kind];
	const KindGlyph = kind.icon;
	const page = webUrl(report.url);
	const { headline } = reportSummary(report.message);
	const contact = report.contact?.trim();
	const decision = (
		label: string,
		hint: string,
		to: Status,
		primary = false
	) => (
		<Button
			variant={primary ? "default" : "outline"}
			disabled={busy}
			onClick={() => onDecide(report, to)}
			aria-keyshortcuts={hints ? hint.toLowerCase() : undefined}
			className="h-11 max-[359px]:px-2 lg:h-9"
		>
			{label}
			{hints && (
				<Key
					className={cn(
						"ml-1 hidden lg:inline-flex",
						primary
							? "bg-primary-foreground/15 text-primary-foreground"
							: "bg-background text-foreground"
					)}
				>
					{hint}
				</Key>
			)}
		</Button>
	);
	return (
		<article
			ref={ref}
			aria-label={`Feedback from ${reporter}`}
			data-reading={search.id ? "" : undefined}
			className="-mx-4 -mt-2 flex min-h-0 flex-col pb-24 lg:mx-0 lg:mt-0 lg:h-full lg:rounded-xl lg:border lg:bg-card lg:pb-0"
		>
			<div className="sticky top-0 z-20 flex min-h-11 items-center justify-between gap-3 border-b bg-background px-4 lg:hidden">
				<Link
					to={INBOX}
					search={{ ...search, id: undefined }}
					resetScroll={false}
					className={cn(
						"flex min-h-11 shrink-0 items-center gap-1 text-sm text-muted-foreground hover:text-foreground",
						focusRing
					)}
				>
					<ArrowLeft aria-hidden className="size-4" />
					Back to {statusLabels[search.status]}
				</Link>
				{position && (
					<div className="flex items-center gap-1">
						<span className="text-sm text-muted-foreground tabular-nums">
							{position.at} of {position.of}
						</span>
						<Neighbor
							label="Previous report"
							icon={ChevronUp}
							search={search}
							id={position.previous}
							onOpen={onNeighbor}
						/>
						<Neighbor
							label="Next report"
							icon={ChevronDown}
							search={search}
							id={position.next}
							onOpen={onNeighbor}
						/>
					</div>
				)}
			</div>
			<header className="space-y-3 border-b px-4 py-4 lg:px-6 lg:pt-5">
				<h2 className="sr-only">{headline}</h2>
				<div className="flex items-start gap-3">
					<span
						aria-hidden
						className="flex size-10 shrink-0 items-center justify-center rounded-full bg-muted text-sm font-semibold"
					>
						{reporterInitials(reporter)}
					</span>
					<div className="min-w-0 flex-1">
						<span className="font-medium wrap-anywhere">
							<Address value={reporter} />
						</span>
						<div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
							<time dateTime={new Date(report.ts).toISOString()}>
								{formatDateTime(report.ts)}
							</time>
							{contact && contact !== report.userEmail && (
								<span className="wrap-anywhere">
									Contact: {contact}
								</span>
							)}
							<span className="flex items-center gap-1">
								<KindGlyph
									aria-hidden
									className={cn(
										"size-4",
										toneClasses.text[kind.tone]
									)}
								/>
								{kind.label}
							</span>
							<StatusPill tone={statusTones[report.status]}>
								{statusLabels[report.status]}
							</StatusPill>
							{report.status !== "open" && (
								<span>
									Updated{" "}
									{formatAgo(report.updatedAt).replace(
										"Yesterday",
										"yesterday"
									)}
								</span>
							)}
						</div>
					</div>
				</div>
				<div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
					{report.userEmail && (
						<a
							href={`mailto:${report.userEmail}?subject=${encodeURIComponent(`Your ${appName} feedback`)}`}
							className={cn(
								"inline-flex min-h-11 items-center gap-1.5 hover:text-foreground hover:underline lg:min-h-8",
								focusRing
							)}
						>
							<Mail aria-hidden className="size-4" />
							<span>
								Reply
								<span className="max-sm:sr-only">
									{" "}
									by email
								</span>
							</span>
						</a>
					)}
					{page && (
						<a
							href={page.toString()}
							target="_blank"
							rel="noreferrer noopener"
							className={cn(
								"inline-flex min-h-11 items-center gap-1.5 hover:text-foreground hover:underline lg:min-h-8",
								focusRing
							)}
						>
							<ExternalLink aria-hidden className="size-4" />
							<span>
								<span className="max-sm:sr-only">
									Sent from{" "}
								</span>
								{reportArea(report.url)}
								<span className="sr-only">
									{" "}
									(opens in a new tab)
								</span>
							</span>
							<span
								title={reportPath(report.url) ?? undefined}
								className="hidden max-w-72 truncate text-xs md:inline"
							>
								{reportPath(report.url)}
							</span>
						</a>
					)}
					{report.replayAvailable && (
						<Link
							to="/ts_admin/turret/replay-sessions/$sessionId"
							params={{ sessionId: report.sessionId }}
							search={{
								t: Math.max(0, report.ts - REPLAY_LEAD_MS),
							}}
							className={cn(
								"inline-flex min-h-11 items-center gap-1.5 hover:text-foreground hover:underline lg:min-h-8",
								focusRing
							)}
						>
							<PlayCircle aria-hidden className="size-4" />
							<span>
								<span className="max-sm:sr-only">
									Watch the{" "}
								</span>
								<span className="max-sm:capitalize">
									session
								</span>
							</span>
						</Link>
					)}
					{report.issueFingerprint && (
						<Link
							to="/ts_admin/turret/issues/$fingerprint"
							params={{ fingerprint: report.issueFingerprint }}
							search={{ report: report.id }}
							className={cn(
								"inline-flex min-h-11 items-center gap-1.5 hover:text-foreground hover:underline lg:min-h-8",
								focusRing
							)}
						>
							<Link2 aria-hidden className="size-4" />
							View issue
						</Link>
					)}
				</div>
			</header>

			<div
				ref={readerRef}
				tabIndex={0}
				role="region"
				aria-label={`Message from ${reporterName(reporter)}: ${headline}`}
				onScroll={(event) => onRead(event.currentTarget.scrollTop)}
				className="min-h-0 flex-1 overflow-y-auto p-4 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset data-quiet:ring-0 lg:px-6 lg:pt-6 lg:pb-16"
			>
				<Message text={report.message} />
			</div>

			<footer
				data-bottom-bar
				className="fixed inset-x-0 bottom-0 z-30 space-y-2 border-t bg-card px-4 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] lg:static lg:rounded-b-xl lg:px-6"
			>
				{error && (
					<p role="alert" className="text-sm text-destructive">
						{error}
					</p>
				)}
				<div className="flex items-center gap-1 min-[360px]:gap-2">
					{report.status === "open" && (
						<>
							{decision("Mark triaged", "T", "triaged", true)}
							{decision("Resolve", "E", "resolved")}
						</>
					)}
					{report.status === "triaged" && (
						<>
							{decision("Resolve", "E", "resolved", true)}
							{decision("Move to New", "N", "open")}
						</>
					)}
					{report.status === "resolved" &&
						decision("Reopen", "N", "open")}
					{!report.issueFingerprint && (
						<Button
							variant="ghost"
							disabled={busy}
							onClick={() => onCreateIssue(report)}
							aria-keyshortcuts={hints ? "i" : undefined}
							className="h-11 max-[359px]:px-2 lg:h-9"
						>
							Create issue
							{hints && (
								<Key className="ml-1 hidden bg-tone-neutral text-tone-neutral-foreground lg:inline-flex">
									I
								</Key>
							)}
						</Button>
					)}
					<div className="-mr-2.5 ml-auto hidden lg:block">
						{help}
					</div>
				</div>
			</footer>
		</article>
	);
}
