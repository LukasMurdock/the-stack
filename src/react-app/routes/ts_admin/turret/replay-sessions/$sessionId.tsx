import {
	turretListPageDefaults,
	turretBreadcrumbPageDefaults,
	turretSpanPageDefaults,
} from "@/contracts/turret-pagination";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import {
	Empty,
	EmptyContent,
	EmptyDescription,
	EmptyHeader,
	EmptyTitle,
} from "@/components/ui/empty";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import {
	turretReplaySessionBreadcrumbsQueryOptions,
	turretReplaySessionErrorsQueryOptions,
	turretReplaySessionFeedbackQueryOptions,
	turretReplaySessionMetaQueryOptions,
	turretReplaySessionSpansQueryOptions,
} from "../../../../features/turret/queries";

import { replaySessionSearchSchema } from "../../../../features/turret/session/replaySearch";
import { ReplaySessionTabs } from "../../../../features/turret/session/ReplaySessionTabs";
import { useReplayPlayer } from "../../../../features/turret/session/useReplayPlayer";

const Route = createFileRoute("/ts_admin/turret/replay-sessions/$sessionId")({
	validateSearch: replaySessionSearchSchema,
	component: TurretReplaySessionPage,
});

function ReplayStatusBanner(props: {
	status: ReturnType<typeof useReplayPlayer>["status"];
	ready: boolean;
}) {
	if (props.status.state === "error") {
		return (
			<div className="text-sm text-destructive">
				Failed to load replay: {props.status.message}
			</div>
		);
	}
	if (props.status.state === "loading") {
		return (
			<div className="text-sm text-muted-foreground">
				Loading replay… {props.status.loaded}/{props.status.total}
			</div>
		);
	}
	if (props.status.state === "ready" && props.ready) {
		return (
			<div className="text-xs text-muted-foreground">
				Loaded {props.status.events.length} events
			</div>
		);
	}
	return null;
}

function TurretReplaySessionPage() {
	const navigate = useNavigate();
	const { sessionId } = Route.useParams();
	const { t } = Route.useSearch();
	const metaQuery = useQuery(turretReplaySessionMetaQueryOptions(sessionId));
	const errorsQuery = useQuery(
		turretReplaySessionErrorsQueryOptions(sessionId)
	);
	const feedbackQuery = useQuery(
		turretReplaySessionFeedbackQueryOptions(sessionId, {
			limit: turretListPageDefaults.limit,
			offset: 0,
		})
	);
	const [breadcrumbsOffset, setBreadcrumbsOffset] = useState(0);
	const breadcrumbsLimit = turretBreadcrumbPageDefaults.limit;
	const breadcrumbsQuery = useQuery(
		turretReplaySessionBreadcrumbsQueryOptions(sessionId, {
			limit: breadcrumbsLimit,
			offset: breadcrumbsOffset,
		})
	);
	const sessionSpansQuery = useQuery(
		turretReplaySessionSpansQueryOptions(sessionId, {
			limit: turretSpanPageDefaults.limit,
			offset: 0,
		})
	);

	const {
		chunksQuery,
		playerHostRef,
		sortedSeqs,
		status: replayStatus,
		ready: replayReady,
		consoleItems,
		seek,
	} = useReplayPlayer(sessionId, {
		startAt:
			t === undefined ? undefined : { key: `${sessionId}:${t}`, ts: t },
	});

	return (
		<section className="space-y-4">
			<div className="flex flex-wrap items-start justify-between gap-3">
				<div className="space-y-1">
					<h1 className="text-2xl font-semibold tracking-tight">
						Replay session
					</h1>
					<p className="text-sm text-muted-foreground">{sessionId}</p>
				</div>
				<div className="flex items-center gap-2">
					<Button
						type="button"
						variant="outline"
						onClick={() =>
							navigate({
								to: "/ts_admin/turret/replay-sessions",
								search: {},
							})
						}
					>
						Replay sessions
					</Button>
					<Button
						type="button"
						variant="outline"
						onClick={() =>
							navigate({
								to: "/ts_admin/turret/issues",
								search: {},
							})
						}
					>
						Issues
					</Button>
				</div>
			</div>

			<Card>
				<CardHeader>
					<CardTitle>Replay</CardTitle>
				</CardHeader>
				<CardContent>
					{replayStatus.state === "idle" &&
					sortedSeqs.length === 0 ? (
						<Empty>
							<EmptyHeader>
								<EmptyTitle>No replay data yet</EmptyTitle>
								<EmptyDescription>
									This replay session has no chunks indexed in
									Turret.
								</EmptyDescription>
							</EmptyHeader>
							<EmptyContent />
						</Empty>
					) : (
						<div className="space-y-2">
							<ReplayStatusBanner
								status={replayStatus}
								ready={replayReady}
							/>
						</div>
					)}
					<div
						ref={playerHostRef}
						className={
							sortedSeqs.length === 0
								? "hidden"
								: "mt-2 min-h-[420px] overflow-hidden rounded-md border bg-background"
						}
					/>
				</CardContent>
			</Card>

			<ReplaySessionTabs
				metaLoading={metaQuery.isLoading}
				metaError={metaQuery.isError}
				session={metaQuery.data?.session}
				chunkIndexCount={chunksQuery.data?.chunks.length ?? 0}
				errorsLoading={errorsQuery.isLoading}
				errorsError={errorsQuery.isError}
				errors={errorsQuery.data?.errors ?? []}
				feedbackLoading={feedbackQuery.isLoading}
				feedbackError={feedbackQuery.isError}
				feedback={feedbackQuery.data?.feedback ?? []}
				consoleItems={consoleItems}
				breadcrumbsLoading={breadcrumbsQuery.isLoading}
				breadcrumbsError={breadcrumbsQuery.isError}
				breadcrumbs={breadcrumbsQuery.data?.breadcrumbs ?? []}
				spansLoading={sessionSpansQuery.isLoading}
				spansError={sessionSpansQuery.isError}
				spansByBreadcrumbId={
					sessionSpansQuery.data?.spansByBreadcrumbId ?? {}
				}
				spansHasMore={Boolean(sessionSpansQuery.data?.hasMore)}
				breadcrumbsOffset={breadcrumbsOffset}
				breadcrumbsLimit={breadcrumbsLimit}
				setBreadcrumbsOffset={setBreadcrumbsOffset}
				replayReady={replayReady}
				onSeek={seek}
				onOpenAllFeedback={() => {
					void navigate({ to: "/ts_admin/turret/feedback" });
				}}
			/>
		</section>
	);
}

export { Route };
