import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ChartContainer } from "@/components/ui/chart";
import { Area, AreaChart, Tooltip, XAxis, YAxis } from "recharts";

export {
	RecentReplaySessionsCard,
	RecentUsersCard,
} from "./DashboardRecentCards";

type DashboardUserMetrics = {
	usersWithRetainedReplays24h: number;
	newUsers24h: number;
	totalUsersNow: number;
	totalUsersDeltaPct: number | null;
	newUsersDeltaPctWoW: number | null;
	retentionDeltaPctWoW: number | null;
	seriesTotalUsersWeekly: Array<{ weekStartMs: number; value: number }>;
	seriesNewUsersWeekly: Array<{ weekStartMs: number; value: number }>;
	seriesNewUserRetentionWeeklyPct: Array<{
		weekStartMs: number;
		value: number | null;
	}>;
};

function formatCompact(n: number): string {
	try {
		return new Intl.NumberFormat(undefined, {
			notation: "compact",
		}).format(n);
	} catch {
		return String(n);
	}
}

function formatPct(pct: number): string {
	const sign = pct > 0 ? "+" : "";
	return `${sign}${pct.toFixed(0)}%`;
}

function DeltaLine(props: { pct: number | null | undefined; label: string }) {
	if (
		props.pct === null ||
		props.pct === undefined ||
		!Number.isFinite(props.pct)
	) {
		return (
			<div className="text-xs text-muted-foreground">
				{props.label}: n/a
			</div>
		);
	}
	const positive = props.pct >= 0;
	return (
		<div
			className={
				"text-xs " +
				(positive
					? "text-emerald-700 dark:text-emerald-300"
					: "text-rose-700 dark:text-rose-300")
			}
		>
			{formatPct(props.pct)} {props.label}
		</div>
	);
}

type Point = { weekStartMs: number; value: number };
type PointNullable = { weekStartMs: number; value: number | null };

function SparkArea(props: {
	data: Array<Point | PointNullable>;
	valueKey: string;
}) {
	return (
		<ChartContainer
			config={{
				v: { label: "value", color: "var(--color-chart-2)" },
			}}
			className="aspect-auto h-24 w-full"
		>
			<AreaChart
				data={props.data}
				margin={{ left: 0, right: 0, top: 4, bottom: 0 }}
			>
				<XAxis dataKey="weekStartMs" hide />
				<YAxis hide />
				<Tooltip wrapperStyle={{ display: "none" }} />
				<Area
					type="monotone"
					dataKey={props.valueKey}
					stroke="var(--color-chart-2)"
					fill="var(--color-chart-2)"
					fillOpacity={0.15}
					strokeWidth={2}
					connectNulls
				/>
			</AreaChart>
		</ChartContainer>
	);
}

function metricValueLabel(
	isLoading: boolean,
	formatted: string | null
): string {
	if (isLoading) {
		return "…";
	}
	return formatted ?? "-";
}

function latestRetentionLabel(
	dashboard: DashboardUserMetrics | undefined
): string | null {
	if (!dashboard) {
		return null;
	}
	const value = dashboard.seriesNewUserRetentionWeeklyPct.at(-1)?.value;
	if (value === null || value === undefined) {
		return "-";
	}
	return `${value.toFixed(1)}%`;
}

export function ReplayUsersCard(props: {
	isLoading: boolean;
	dashboard: DashboardUserMetrics | undefined;
}) {
	const { isLoading, dashboard } = props;
	return (
		<Card>
			<CardHeader>
				<CardTitle>Replay Users</CardTitle>
			</CardHeader>
			<CardContent className="space-y-3">
				<div className="space-y-1">
					<div className="text-xs text-muted-foreground">
						Users with retained replays from the last 24 hours
					</div>
					<div className="text-3xl font-semibold tabular-nums">
						{metricValueLabel(
							isLoading,
							dashboard
								? dashboard.usersWithRetainedReplays24h.toLocaleString()
								: null
						)}
					</div>
				</div>
				<Separator />
				<div className="space-y-1">
					<div className="text-sm font-medium">New Users</div>
					<div className="text-xs text-muted-foreground">
						Users who signed up in the last 24 hours
					</div>
					<div className="text-2xl font-semibold tabular-nums">
						{metricValueLabel(
							isLoading,
							dashboard
								? dashboard.newUsers24h.toLocaleString()
								: null
						)}
					</div>
				</div>
			</CardContent>
		</Card>
	);
}

export function UsersGrowthCard(props: {
	isLoading: boolean;
	dashboard: DashboardUserMetrics | undefined;
}) {
	const { isLoading, dashboard } = props;
	return (
		<Card>
			<CardHeader>
				<CardTitle>Users</CardTitle>
			</CardHeader>
			<CardContent>
				<Tabs defaultValue="total" className="w-full">
					<TabsList>
						<TabsTrigger value="total">Total users</TabsTrigger>
						<TabsTrigger value="new">New users</TabsTrigger>
						<TabsTrigger value="retention">Retention</TabsTrigger>
					</TabsList>
					<TabsContent value="total" className="mt-3">
						<div className="text-xs text-muted-foreground">
							Total Users (Last 8 weeks)
						</div>
						<div className="mt-1 flex items-baseline justify-between gap-3">
							<div className="text-3xl font-semibold tabular-nums">
								{metricValueLabel(
									isLoading,
									dashboard
										? formatCompact(dashboard.totalUsersNow)
										: null
								)}
							</div>
							{dashboard ? (
								<DeltaLine
									pct={dashboard.totalUsersDeltaPct}
									label="from previous week"
								/>
							) : null}
						</div>
						{dashboard ? (
							<SparkArea
								data={dashboard.seriesTotalUsersWeekly.map(
									(p) => ({
										...p,
										v: p.value,
									})
								)}
								valueKey="v"
							/>
						) : (
							<div className="h-24" />
						)}
					</TabsContent>
					<TabsContent value="new" className="mt-3">
						<div className="text-xs text-muted-foreground">
							New Users (Last 8 weeks)
						</div>
						<div className="mt-1 flex items-baseline justify-between gap-3">
							<div className="text-3xl font-semibold tabular-nums">
								{metricValueLabel(
									isLoading,
									dashboard
										? formatCompact(
												dashboard.seriesNewUsersWeekly.at(
													-1
												)?.value ?? 0
											)
										: null
								)}
							</div>
							{dashboard ? (
								<DeltaLine
									pct={dashboard.newUsersDeltaPctWoW}
									label="from previous week"
								/>
							) : null}
						</div>
						{dashboard ? (
							<SparkArea
								data={dashboard.seriesNewUsersWeekly.map(
									(p) => ({
										...p,
										v: p.value,
									})
								)}
								valueKey="v"
							/>
						) : (
							<div className="h-24" />
						)}
					</TabsContent>
					<TabsContent value="retention" className="mt-3">
						<div className="text-xs text-muted-foreground">
							New-user retention (week +1)
						</div>
						<div className="mt-1 flex items-baseline justify-between gap-3">
							<div className="text-3xl font-semibold tabular-nums">
								{metricValueLabel(
									isLoading,
									latestRetentionLabel(dashboard)
								)}
							</div>
							{dashboard ? (
								<DeltaLine
									pct={dashboard.retentionDeltaPctWoW}
									label="from previous week"
								/>
							) : null}
						</div>
						{dashboard ? (
							<SparkArea
								data={dashboard.seriesNewUserRetentionWeeklyPct.map(
									(p) => ({
										...p,
										v: p.value,
									})
								)}
								valueKey="v"
							/>
						) : (
							<div className="h-24" />
						)}
					</TabsContent>
				</Tabs>
			</CardContent>
		</Card>
	);
}
