import { Link } from "@tanstack/react-router";
import { CircleCheck, Keyboard, X } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Button, buttonVariants } from "@/components/ui/button";
import {
	Empty,
	EmptyContent,
	EmptyDescription,
	EmptyHeader,
	EmptyMedia,
	EmptyTitle,
} from "@/components/ui/empty";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "@/components/ui/popover";
import { Switch } from "@/components/ui/switch";
import { Key } from "./FeedbackReportPane";
import { INBOX, statusLabels } from "./feedbackTypes";
import type { Decided, InboxSearch, IssuedDecision } from "./feedbackTypes";

const shortcutList = [
	["J / K", "Next or previous report"],
	["T", "Mark triaged"],
	["E", "Resolve"],
	["N", "Move to New or reopen"],
	["I", "Create issue"],
	["Z", "Undo"],
	["/", "Search"],
	["?", "Show this list"],
] as const;

export function ShortcutsHelp({
	open,
	onOpenChange,
	enabled,
	onEnabledChange,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	enabled: boolean;
	onEnabledChange: (enabled: boolean) => void;
}) {
	return (
		<Popover open={open} onOpenChange={onOpenChange}>
			<PopoverTrigger
				render={
					<Button variant="ghost" size="sm">
						<Keyboard aria-hidden className="size-4" />
						Shortcuts
					</Button>
				}
			/>
			<PopoverContent align="end" side="top" className="w-72 gap-3">
				<label className="flex items-center justify-between gap-3 text-sm font-medium">
					Keyboard shortcuts
					<Switch
						checked={enabled}
						onCheckedChange={(checked) => onEnabledChange(checked)}
					/>
				</label>
				<dl className="space-y-2 border-t pt-3 text-sm">
					{shortcutList.map(([key, label]) => (
						<div
							key={key}
							className="flex items-center justify-between gap-3"
						>
							<dt className="text-muted-foreground">{label}</dt>
							<dd>
								<Key
									aria-hidden={false}
									className="bg-tone-neutral text-tone-neutral-foreground"
								>
									{key}
								</Key>
							</dd>
						</div>
					))}
				</dl>
			</PopoverContent>
		</Popover>
	);
}

export function NotInView({
	search,
	decided,
	looking,
}: {
	search: InboxSearch;
	decided: boolean;
	looking: boolean;
}) {
	return (
		<div className="flex h-full flex-col items-center justify-center gap-3 rounded-xl p-8 text-center text-sm text-muted-foreground lg:border">
			{looking ? (
				<p>Finding that report…</p>
			) : (
				<>
					<p>
						{decided
							? "That was the last one here."
							: "That report is no longer here."}
					</p>
					<Link
						to={INBOX}
						search={{ ...search, id: undefined }}
						className={buttonVariants({ variant: "outline" })}
					>
						Back to {statusLabels[search.status]}
					</Link>
				</>
			)}
		</div>
	);
}

export function InboxMessage({
	alert = false,
	icon: Icon,
	title,
	detail,
	action,
}: {
	alert?: boolean;
	icon: LucideIcon;
	title: string;
	detail?: string;
	action?: ReactNode;
}) {
	return (
		<Empty role={alert ? "alert" : undefined}>
			<EmptyHeader>
				<EmptyMedia variant="icon">
					<Icon aria-hidden />
				</EmptyMedia>
				<EmptyTitle>{title}</EmptyTitle>
				{detail && <EmptyDescription>{detail}</EmptyDescription>}
			</EmptyHeader>
			{action && <EmptyContent>{action}</EmptyContent>}
		</Empty>
	);
}

export function FeedbackToasts(props: {
	creatingIssue: boolean;
	issued: IssuedDecision | null;
	done: Decided | null;
	shortcuts: boolean;
	onHoldChange: (held: boolean) => void;
	onUndoIssue: () => void;
	onDismissIssued: () => void;
	onUndoDone: () => void;
	onDismissDone: () => void;
}) {
	return (
		<div
			aria-live="polite"
			onMouseEnter={() => props.onHoldChange(true)}
			onMouseLeave={() => props.onHoldChange(false)}
			onFocus={() => props.onHoldChange(true)}
			onBlur={() => props.onHoldChange(false)}
			className="pointer-events-none fixed inset-x-0 bottom-[calc(6rem+env(safe-area-inset-bottom))] z-40 mx-auto flex max-w-7xl justify-center px-4 lg:pl-[calc(24rem+2rem)]"
		>
			{props.creatingIssue && (
				<div className="pointer-events-auto rounded-full border bg-popover px-4 py-2.5 text-sm shadow-lg">
					Creating issue…
				</div>
			)}
			{props.issued && !props.done && (
				<div className="pointer-events-auto flex max-w-full items-center gap-1 rounded-3xl border bg-popover py-1 pr-1 pl-3 text-sm shadow-lg sm:gap-2 sm:pl-4">
					<CircleCheck
						aria-hidden
						className="size-4 shrink-0 text-tone-done-foreground"
					/>
					<span className="min-w-0 leading-tight sm:whitespace-nowrap">
						Issue created
						{props.issued.report.status !== props.issued.to && (
							<span className="block sm:inline">
								<span className="max-sm:hidden"> · </span>
								<span className="sr-only sm:not-sr-only">
									Moved to{" "}
								</span>
								{statusLabels[props.issued.to]}
							</span>
						)}
					</span>
					<Link
						to="/ts_admin/turret/issues/$fingerprint"
						params={{ fingerprint: props.issued.fingerprint }}
						search={{ report: props.issued.report.id }}
						className={buttonVariants({
							variant: "ghost",
							size: "sm",
							className: "h-11 shrink-0 max-sm:px-2 lg:h-8",
						})}
						aria-label="View issue"
					>
						<span className="sm:hidden">View</span>
						<span className="hidden sm:inline">View issue</span>
					</Link>
					<Button
						size="sm"
						variant="ghost"
						onClick={props.onUndoIssue}
						className="h-11 shrink-0 max-sm:px-2 lg:h-8"
					>
						Undo
						{props.shortcuts && (
							<Key className="ml-1 hidden bg-tone-neutral text-tone-neutral-foreground lg:inline-flex">
								Z
							</Key>
						)}
					</Button>
					<Button
						size="icon-sm"
						variant="ghost"
						aria-label="Dismiss"
						onClick={props.onDismissIssued}
						className="size-11 shrink-0 lg:size-8"
					>
						<X aria-hidden className="size-4" />
					</Button>
				</div>
			)}
			{props.done && (
				<div className="pointer-events-auto flex items-center gap-2 rounded-full border bg-popover py-1 pr-1 pl-4 text-sm shadow-lg">
					<CircleCheck
						aria-hidden
						className="size-4 shrink-0 text-tone-done-foreground"
					/>
					<span className="whitespace-nowrap">
						Moved to {statusLabels[props.done.to]}
					</span>
					<Button
						size="sm"
						variant="ghost"
						onClick={props.onUndoDone}
						className="h-11 lg:h-8"
					>
						Undo
						{props.shortcuts && (
							<Key className="ml-1 hidden bg-tone-neutral text-tone-neutral-foreground lg:inline-flex">
								Z
							</Key>
						)}
					</Button>
					<Button
						size="icon-sm"
						variant="ghost"
						aria-label="Dismiss"
						onClick={props.onDismissDone}
						className="size-11 lg:size-8"
					>
						<X aria-hidden className="size-4" />
					</Button>
				</div>
			)}
		</div>
	);
}
