import { turretListPageDefaults } from "@/contracts/turret-pagination";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";

import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";

import {
	turretReplaySessionsQueryOptions,
	turretDashboardUsersQueryOptions,
	turretIssuesQueryOptions,
	turretSummaryQueryOptions,
} from "../../../features/turret/queries";
import { BackendHealthSection } from "../../../features/turret/dashboard/BackendHealthSection";
import {
	RecentReplaySessionsCard,
	RecentUsersCard,
	ReplayUsersCard,
	UsersGrowthCard,
} from "../../../features/turret/dashboard/DashboardCards";
import {
	LastHourReplayCard,
	ReplayTotalValue,
} from "../../../features/turret/dashboard/ReplayTotals";
import { DAY_MS } from "@/lib/time";

const Route = createFileRoute("/ts_admin/turret/")({
	component: TurretDashboardPage,
});

function formatOpenIssuesLabel(args: {
	isLoading: boolean;
	isError: boolean;
	count: number | undefined;
}): string {
	if (args.isLoading) {
		return "…";
	}
	if (args.isError || args.count === undefined) {
		return "-";
	}
	if (args.count >= turretListPageDefaults.limit) {
		return `${turretListPageDefaults.limit}+`;
	}
	return String(args.count);
}

function TurretDashboardPage() {
	const navigate = useNavigate();

	// Anchor time for this mount so the queryKey stays stable.
	const [now] = useState(() => Date.now());
	const openIssuesQuery = useQuery(
		turretIssuesQueryOptions({
			status: "open",
			from: now - DAY_MS,
			to: now,
			limit: turretListPageDefaults.limit,
			offset: 0,
		})
	);
	const dashboardUsersQuery = useQuery(
		turretDashboardUsersQueryOptions({ to: now })
	);
	const summaryQuery = useQuery(turretSummaryQueryOptions);
	// Preview only feeds the recent list; counts come from the summary.
	const sessionsPreviewQuery = useQuery(
		turretReplaySessionsQueryOptions({
			from: now - 60 * 60 * 1000,
			to: now,
			limit: 10,
			offset: 0,
		})
	);
	const recentUsersQuery = useQuery(
		turretReplaySessionsQueryOptions({
			from: now - DAY_MS,
			to: now,
			limit: 200,
			offset: 0,
		})
	);

	const sessions = sessionsPreviewQuery.data?.sessions ?? [];
	const openIssuesLabel = formatOpenIssuesLabel({
		isLoading: openIssuesQuery.isLoading,
		isError: openIssuesQuery.isError,
		count: openIssuesQuery.data?.issues.length,
	});

	const dashboard = dashboardUsersQuery.data;
	const recentUserRows = useMemo(() => {
		const recentSessions = recentUsersQuery.data?.sessions ?? [];
		const out: typeof recentSessions = [];
		const seen = new Set<string>();
		for (const s of recentSessions) {
			const key = s.userId;
			if (!key || seen.has(key)) {
				continue;
			}
			seen.add(key);
			out.push(s);
			if (out.length >= 10) {
				break;
			}
		}
		return out;
	}, [recentUsersQuery.data?.sessions]);

	function openReplaySession(sessionId: string) {
		void navigate({
			to: "/ts_admin/turret/replay-sessions/$sessionId",
			params: { sessionId },
		});
	}

	return (
		<section className="space-y-4">
			<div className="flex flex-wrap items-start justify-between gap-3">
				<div className="space-y-1">
					<h1 className="text-2xl font-semibold tracking-tight">
						Turret
					</h1>
					<p className="text-sm text-muted-foreground">
						Internal observability dashboard.
					</p>
				</div>
				<div className="flex flex-wrap items-center gap-2">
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
					<Button
						type="button"
						variant="outline"
						onClick={() =>
							navigate({ to: "/ts_admin/turret/feedback" })
						}
					>
						Feedback
					</Button>
					<Button
						type="button"
						variant="outline"
						onClick={() =>
							navigate({
								to: "/ts_admin/turret/outcomes",
								search: {},
							})
						}
					>
						Outcomes
					</Button>
					<Button
						type="button"
						variant="outline"
						onClick={() =>
							navigate({ to: "/ts_admin/turret/settings" })
						}
					>
						Settings
					</Button>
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
						View replay sessions
					</Button>
				</div>
			</div>

			<div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
				<ReplayUsersCard
					isLoading={dashboardUsersQuery.isLoading}
					dashboard={dashboard}
				/>
				<UsersGrowthCard
					isLoading={dashboardUsersQuery.isLoading}
					dashboard={dashboard}
				/>
				<RecentUsersCard
					isLoading={recentUsersQuery.isLoading}
					isError={recentUsersQuery.isError}
					rows={recentUserRows}
					onOpenSession={openReplaySession}
				/>
				<LastHourReplayCard query={summaryQuery} />

				<Card>
					<CardHeader>
						<CardTitle>Errors</CardTitle>
					</CardHeader>
					<CardContent className="space-y-3 text-sm">
						<div className="space-y-1">
							<div className="text-xs text-muted-foreground">
								Open issues (last 24h)
							</div>
							<div className="text-3xl font-semibold tabular-nums">
								{openIssuesLabel}
							</div>
						</div>
						<Separator />
						<div className="flex items-center justify-between gap-3">
							<div className="text-muted-foreground">
								Error replay sessions (1h)
							</div>
							<div className="font-medium tabular-nums">
								<ReplayTotalValue
									query={summaryQuery}
									field="errorReplaySessions"
								/>
							</div>
						</div>
						<div className="flex flex-wrap gap-2 pt-1">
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
								Open inbox
							</Button>
							<Button
								type="button"
								variant="outline"
								onClick={() =>
									navigate({
										to: "/ts_admin/turret/replay-sessions",
										search: {
											hasError: true,
											offset: 0,
										},
									})
								}
							>
								View error replay sessions
							</Button>
						</div>
					</CardContent>
				</Card>
			</div>

			<BackendHealthSection query={summaryQuery} />

			<RecentReplaySessionsCard
				isLoading={sessionsPreviewQuery.isLoading}
				isError={sessionsPreviewQuery.isError}
				sessions={sessions}
				onOpenSession={openReplaySession}
			/>
		</section>
	);
}

export { Route };
