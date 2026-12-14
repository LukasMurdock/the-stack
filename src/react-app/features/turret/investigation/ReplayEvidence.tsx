import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import type { RefObject } from "react";

import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
	turretBreadcrumbPageDefaults,
	turretListPageDefaults,
	turretSpanPageDefaults,
} from "@/contracts/turret-pagination";

import {
	turretFeedbackIssueMutation,
	turretReplaySessionBreadcrumbsQueryOptions,
	turretReplaySessionErrorsQueryOptions,
	turretReplaySessionFeedbackQueryOptions,
	turretReplaySessionSpansQueryOptions,
} from "../queries";
import type {
	ReplayConsoleItem,
	useReplayPlayer,
} from "../session/useReplayPlayer";
import { InvestigationTimeline } from "./InvestigationTimeline";
import {
	NEARBY_AFTER_MS,
	NEARBY_BEFORE_MS,
	REPLAY_LEAD_MS,
	buildInvestigationTimeline,
	nearbyWindow,
} from "./timeline";
import type { InvestigationFocus } from "./timeline";

type TimelineScope = "nearby" | "session";

function replayStatusText(
	status: ReturnType<typeof useReplayPlayer>["status"],
	ready: boolean,
	focusLabel: string
): string | null {
	if (status.state === "loading") {
		return `Loading replay… ${status.loaded}/${status.total}`;
	}
	if (status.state === "error") {
		return `Failed to load replay: ${status.message}`;
	}
	if (ready) {
		return `Positioned ${REPLAY_LEAD_MS / 1000}s before the ${focusLabel}. Use Jump in the timeline to move to other evidence.`;
	}
	return null;
}

// The embedded player for a replay session, with a link to the full replay
// session page at the current start position.
export function ReplayCard({
	sessionId,
	startTs,
	focusLabel,
	playerHostRef,
	status,
	ready,
}: {
	sessionId: string;
	startTs: number;
	focusLabel: string;
	playerHostRef: RefObject<HTMLDivElement | null>;
	status: ReturnType<typeof useReplayPlayer>["status"];
	ready: boolean;
}) {
	return (
		<Card>
			<CardHeader>
				<div className="flex flex-wrap items-center justify-between gap-3">
					<CardTitle>Replay</CardTitle>
					<Link
						to="/ts_admin/turret/replay-sessions/$sessionId"
						params={{ sessionId }}
						search={{ t: startTs }}
						className={buttonVariants({
							variant: "outline",
							size: "sm",
						})}
					>
						Open replay session
					</Link>
				</div>
			</CardHeader>
			<CardContent>
				<div className="text-xs text-muted-foreground">
					{replayStatusText(status, ready, focusLabel)}
				</div>
				<div
					ref={playerHostRef}
					className="mt-2 min-h-[420px] overflow-hidden rounded-md border bg-background"
				/>
			</CardContent>
		</Card>
	);
}

function TimelineNotices(props: {
	linkError: string | null;
	failed: Array<string>;
	replayReady: boolean;
	requestsTruncated: boolean;
	spansTruncated: boolean;
}) {
	return (
		<>
			{props.linkError ? (
				<div className="text-sm text-destructive">
					Couldn&apos;t link the report: {props.linkError}
				</div>
			) : null}
			{props.failed.length > 0 ? (
				<div className="text-sm text-destructive">
					Failed to load {props.failed.join(", ")}. The timeline is
					incomplete.
				</div>
			) : null}
			{!props.replayReady ? (
				<div className="text-xs text-muted-foreground">
					Console output appears once the replay loads.
				</div>
			) : null}
			{props.requestsTruncated || props.spansTruncated ? (
				<div className="text-xs text-muted-foreground">
					{props.requestsTruncated
						? `Showing the first ${turretBreadcrumbPageDefaults.limit} requests in this range. `
						: ""}
					{props.spansTruncated ? "Some D1 spans are not shown." : ""}
				</div>
			) : null}
		</>
	);
}

// Merges the replay session's requests, console output, errors, and reports
// around the focused evidence. Reports here can be linked to the issue.
export function SessionTimeline(props: {
	sessionId: string;
	focus: InvestigationFocus;
	fingerprint: string;
	matchedRequestId: string | null;
	consoleItems: Array<ReplayConsoleItem>;
	replay: { ready: boolean; onJump: (ts: number) => void };
}) {
	const queryClient = useQueryClient();
	const linkMutation = useMutation(turretFeedbackIssueMutation(queryClient));
	const [scope, setScope] = useState<TimelineScope>("nearby");
	const window = useMemo(
		() => (scope === "nearby" ? nearbyWindow(props.focus.ts) : null),
		[scope, props.focus.ts]
	);
	const errorsQuery = useQuery(
		turretReplaySessionErrorsQueryOptions(props.sessionId)
	);
	const feedbackQuery = useQuery(
		turretReplaySessionFeedbackQueryOptions(props.sessionId, {
			limit: turretListPageDefaults.limit,
			offset: 0,
		})
	);
	const breadcrumbsQuery = useQuery(
		turretReplaySessionBreadcrumbsQueryOptions(props.sessionId, {
			limit: turretBreadcrumbPageDefaults.limit,
			offset: 0,
			...window,
		})
	);
	const spansQuery = useQuery(
		turretReplaySessionSpansQueryOptions(props.sessionId, {
			limit: turretSpanPageDefaults.limit,
			offset: 0,
		})
	);

	const entries = useMemo(
		() =>
			buildInvestigationTimeline({
				errors: errorsQuery.data?.errors ?? [],
				feedback: feedbackQuery.data?.feedback ?? [],
				requests: breadcrumbsQuery.data?.breadcrumbs ?? [],
				console: props.consoleItems,
				window,
			}),
		[
			errorsQuery.data,
			feedbackQuery.data,
			breadcrumbsQuery.data,
			props.consoleItems,
			window,
		]
	);

	const loading =
		errorsQuery.isLoading ||
		feedbackQuery.isLoading ||
		breadcrumbsQuery.isLoading;
	const failed: Array<string> = [];
	if (errorsQuery.isError) {
		failed.push("errors");
	}
	if (feedbackQuery.isError) {
		failed.push("feedback");
	}
	if (breadcrumbsQuery.isError) {
		failed.push("requests");
	}
	if (spansQuery.isError) {
		failed.push("D1 spans");
	}
	const requestsTruncated =
		(breadcrumbsQuery.data?.breadcrumbs.length ?? 0) >=
		turretBreadcrumbPageDefaults.limit;
	const spansTruncated = Boolean(spansQuery.data?.hasMore);

	let timelineContent = (
		<InvestigationTimeline
			entries={entries}
			focus={props.focus}
			fingerprint={props.fingerprint}
			matchedRequestId={props.matchedRequestId}
			spansByBreadcrumbId={spansQuery.data?.spansByBreadcrumbId ?? {}}
			replay={props.replay}
			linkReport={{
				pending: linkMutation.isPending,
				onLink: (feedbackId) =>
					linkMutation.mutate({
						action: "link",
						feedbackId,
						issueFingerprint: props.fingerprint,
					}),
			}}
		/>
	);
	if (loading) {
		timelineContent = (
			<div className="text-sm text-muted-foreground">
				Loading timeline…
			</div>
		);
	} else if (entries.length === 0) {
		timelineContent = (
			<div className="text-sm text-muted-foreground">
				Nothing recorded in this range.
			</div>
		);
	}

	return (
		<Card>
			<CardHeader>
				<div className="flex flex-wrap items-center justify-between gap-3">
					<div className="space-y-1">
						<CardTitle>Timeline</CardTitle>
						<p className="text-xs text-muted-foreground">
							Requests, console output, errors, and feedback from
							this replay session, relative to the{" "}
							{props.focus.kind === "error"
								? "occurrence"
								: "report"}
							.
						</p>
					</div>
					<div className="flex items-center gap-2">
						<Button
							type="button"
							size="sm"
							variant={scope === "nearby" ? "default" : "outline"}
							onClick={() => setScope("nearby")}
						>
							{`${NEARBY_BEFORE_MS / 60_000}m before – ${NEARBY_AFTER_MS / 1000}s after`}
						</Button>
						<Button
							type="button"
							size="sm"
							variant={
								scope === "session" ? "default" : "outline"
							}
							onClick={() => setScope("session")}
						>
							Whole replay session
						</Button>
					</div>
				</div>
			</CardHeader>
			<CardContent className="space-y-3">
				<TimelineNotices
					linkError={
						linkMutation.isError ? linkMutation.error.message : null
					}
					failed={failed}
					replayReady={props.replay.ready}
					requestsTruncated={requestsTruncated}
					spansTruncated={spansTruncated}
				/>
				{timelineContent}
			</CardContent>
		</Card>
	);
}
