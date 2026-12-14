import { Link } from "@tanstack/react-router";
import { Area, AreaChart, Tooltip, XAxis, YAxis } from "recharts";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ChartContainer } from "@/components/ui/chart";
import {
	Empty,
	EmptyContent,
	EmptyDescription,
	EmptyHeader,
	EmptyTitle,
} from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@/components/ui/table";
import { issuePresetSchema } from "../issueSearch";
import type { IssueRangePreset as RangePreset } from "../issueSearch";
import { REPLAY_LEAD_MS } from "../investigation/timeline";
import type { TurretIssueReport } from "../queries";
import { fromLocalDatetimeValue, toLocalDatetimeValue } from "../timeRange";

export type TurretIssueTrendPoint = {
	bucketStartMs: number;
	count: number;
};

export type TurretIssueEventRow = {
	id: string;
	ts: number;
	source: string;
	message: string | null;
	sessionId: string | null;
};

export function IssueReportsCard(props: {
	reports: Array<TurretIssueReport>;
	selectedId: string | null;
	pending: boolean;
	error: string | null;
	onInvestigate: (feedbackId: string) => void;
	onUnlink: (feedbackId: string) => void;
}) {
	return (
		<Card>
			<CardHeader>
				<CardTitle>Reports</CardTitle>
			</CardHeader>
			<CardContent className="space-y-2">
				<p className="text-xs text-muted-foreground">
					Feedback linked to this issue. Unlinking returns a report to
					the feedback inbox; an issue left without occurrences or
					reports no longer appears.
				</p>
				{props.error ? (
					<div className="text-sm text-destructive">
						{props.error}
					</div>
				) : null}
				<Table>
					<TableHeader>
						<TableRow>
							<TableHead>When</TableHead>
							<TableHead>Report</TableHead>
							<TableHead>Reporter</TableHead>
							<TableHead>
								<span className="sr-only">Actions</span>
							</TableHead>
						</TableRow>
					</TableHeader>
					<TableBody>
						{props.reports.map((report) => {
							const selected = report.id === props.selectedId;
							return (
								<TableRow
									key={report.id}
									data-state={
										selected ? "selected" : undefined
									}
								>
									<TableCell className="whitespace-nowrap">
										{new Date(report.ts).toLocaleString()}
									</TableCell>
									<TableCell className="max-w-[520px]">
										<div className="truncate">
											{report.message}
										</div>
										<div className="text-xs text-muted-foreground">
											{report.kind} · {report.status}
											{report.replayAvailable
												? ""
												: " · no replay"}
										</div>
									</TableCell>
									<TableCell className="max-w-[200px] truncate text-xs">
										{report.userEmail ?? report.userId}
									</TableCell>
									<TableCell className="text-right">
										<div className="flex justify-end gap-2">
											<Button
												type="button"
												size="sm"
												variant={
													selected
														? "default"
														: "outline"
												}
												aria-pressed={selected}
												onClick={() =>
													props.onInvestigate(
														report.id
													)
												}
											>
												{selected
													? "Investigating"
													: "Investigate"}
											</Button>
											<Button
												type="button"
												size="sm"
												variant="outline"
												disabled={props.pending}
												onClick={() =>
													props.onUnlink(report.id)
												}
											>
												Unlink
											</Button>
										</div>
									</TableCell>
								</TableRow>
							);
						})}
					</TableBody>
				</Table>
			</CardContent>
		</Card>
	);
}

function TrendChartBody(props: {
	isLoading: boolean;
	isError: boolean;
	points: Array<TurretIssueTrendPoint>;
	bucket: "hour" | "day";
}) {
	if (props.isLoading) {
		return <div className="text-sm text-muted-foreground">Loading…</div>;
	}
	if (props.isError) {
		return (
			<div className="text-sm text-destructive">
				Failed to load trend.
			</div>
		);
	}
	if (props.points.length === 0) {
		return <div className="text-sm text-muted-foreground">No data.</div>;
	}
	return (
		<ChartContainer
			config={{
				count: {
					label: "count",
					color: "var(--color-chart-2)",
				},
			}}
			className="aspect-auto h-56 w-full"
		>
			<AreaChart
				data={props.points}
				margin={{ left: 0, right: 0, top: 8, bottom: 0 }}
			>
				<XAxis
					dataKey="bucketStartMs"
					tickFormatter={(v) => {
						const d = new Date(Number(v));
						return props.bucket === "hour"
							? d.toLocaleTimeString(undefined, {
									hour: "2-digit",
									minute: "2-digit",
								})
							: d.toLocaleDateString();
					}}
					minTickGap={24}
				/>
				<YAxis allowDecimals={false} width={32} />
				<Tooltip
					formatter={(value) => [String(value), "count"]}
					labelFormatter={(label) =>
						new Date(Number(label)).toLocaleString()
					}
				/>
				<Area
					type="monotone"
					dataKey="count"
					stroke="var(--color-chart-2)"
					fill="var(--color-chart-2)"
					fillOpacity={0.15}
					strokeWidth={2}
				/>
			</AreaChart>
		</ChartContainer>
	);
}

export function IssueTrendCard(props: {
	preset: RangePreset;
	bucket: "hour" | "day";
	from: number | undefined;
	to: number | undefined;
	isLoading: boolean;
	isError: boolean;
	points: Array<TurretIssueTrendPoint>;
	onPresetChange: (preset: RangePreset) => void;
	onFromChange: (nextFrom: number | undefined) => void;
	onToChange: (nextTo: number | undefined) => void;
}) {
	return (
		<Card>
			<CardHeader>
				<CardTitle>Trend</CardTitle>
			</CardHeader>
			<CardContent className="space-y-3">
				<div className="flex flex-wrap items-center gap-2">
					{issuePresetSchema.options.map((preset) => (
						<Button
							key={preset}
							variant={
								props.preset === preset ? "default" : "outline"
							}
							type="button"
							onClick={() => props.onPresetChange(preset)}
						>
							{preset === "custom" ? "Custom" : `Last ${preset}`}
						</Button>
					))}
					<div className="text-xs text-muted-foreground">
						bucket: {props.bucket}
					</div>
				</div>

				{props.preset === "custom" ? (
					<div className="grid gap-3 md:grid-cols-2">
						<div>
							<div className="text-sm font-medium">From</div>
							<Input
								type="datetime-local"
								value={toLocalDatetimeValue(props.from)}
								onChange={(e) =>
									props.onFromChange(
										fromLocalDatetimeValue(e.target.value)
									)
								}
							/>
						</div>
						<div>
							<div className="text-sm font-medium">To</div>
							<Input
								type="datetime-local"
								value={toLocalDatetimeValue(props.to)}
								onChange={(e) =>
									props.onToChange(
										fromLocalDatetimeValue(e.target.value)
									)
								}
							/>
						</div>
					</div>
				) : null}

				<TrendChartBody
					isLoading={props.isLoading}
					isError={props.isError}
					points={props.points}
					bucket={props.bucket}
				/>
			</CardContent>
		</Card>
	);
}

function OccurrencesBody(props: {
	isLoading: boolean;
	isError: boolean;
	events: Array<TurretIssueEventRow>;
	selectedErrorId: string | undefined;
	eventsOffset: number;
	eventsLimit: number;
	onSelectOccurrence: (errorId: string) => void;
	onOffsetChange: (nextOffset: number) => void;
}) {
	if (props.isLoading) {
		return <div className="text-sm text-muted-foreground">Loading…</div>;
	}
	if (props.isError) {
		return (
			<div className="text-sm text-destructive">
				Failed to load occurrences.
			</div>
		);
	}
	if (props.events.length === 0) {
		return (
			<Empty>
				<EmptyHeader>
					<EmptyTitle>No occurrences</EmptyTitle>
					<EmptyDescription>
						This issue may have fully expired under retention.
					</EmptyDescription>
				</EmptyHeader>
				<EmptyContent />
			</Empty>
		);
	}
	return (
		<>
			<Table>
				<TableHeader>
					<TableRow>
						<TableHead>When</TableHead>
						<TableHead>Source</TableHead>
						<TableHead>Message</TableHead>
						<TableHead>Replay session</TableHead>
						<TableHead>
							<span className="sr-only">Investigate</span>
						</TableHead>
					</TableRow>
				</TableHeader>
				<TableBody>
					{props.events.map((e) => {
						const selected = e.id === props.selectedErrorId;
						return (
							<TableRow
								key={e.id}
								data-state={selected ? "selected" : undefined}
							>
								<TableCell className="whitespace-nowrap">
									{new Date(e.ts).toLocaleString()}
								</TableCell>
								<TableCell className="whitespace-nowrap">
									{e.source}
								</TableCell>
								<TableCell className="max-w-[520px] truncate">
									{e.message ?? "(no message)"}
								</TableCell>
								<TableCell>
									{e.sessionId ? (
										<Link
											to="/ts_admin/turret/replay-sessions/$sessionId"
											params={{ sessionId: e.sessionId }}
											search={{
												t: Math.max(
													0,
													e.ts - REPLAY_LEAD_MS
												),
											}}
											className="text-xs underline underline-offset-4"
										>
											Open
										</Link>
									) : (
										<span className="text-xs text-muted-foreground">
											-
										</span>
									)}
								</TableCell>
								<TableCell className="text-right">
									<Button
										type="button"
										size="sm"
										variant={
											selected ? "default" : "outline"
										}
										aria-pressed={selected}
										onClick={() =>
											props.onSelectOccurrence(e.id)
										}
									>
										{selected
											? "Investigating"
											: "Investigate"}
									</Button>
								</TableCell>
							</TableRow>
						);
					})}
				</TableBody>
			</Table>

			<div className="mt-4 flex items-center justify-between gap-3">
				<Button
					variant="outline"
					disabled={props.eventsOffset <= 0}
					onClick={() =>
						props.onOffsetChange(
							Math.max(0, props.eventsOffset - props.eventsLimit)
						)
					}
					type="button"
				>
					Prev
				</Button>
				<div className="text-sm text-muted-foreground">
					Showing {props.eventsOffset + 1}–
					{props.eventsOffset + props.events.length}
				</div>
				<Button
					variant="outline"
					disabled={props.events.length < props.eventsLimit}
					onClick={() =>
						props.onOffsetChange(
							props.eventsOffset + props.eventsLimit
						)
					}
					type="button"
				>
					Next
				</Button>
			</div>
		</>
	);
}

export function IssueOccurrencesCard(props: {
	isLoading: boolean;
	isError: boolean;
	events: Array<TurretIssueEventRow>;
	selectedErrorId: string | undefined;
	eventsOffset: number;
	eventsLimit: number;
	onSelectOccurrence: (errorId: string) => void;
	onOffsetChange: (nextOffset: number) => void;
}) {
	return (
		<Card>
			<CardHeader>
				<CardTitle>Occurrences</CardTitle>
			</CardHeader>
			<CardContent>
				<OccurrencesBody {...props} />
			</CardContent>
		</Card>
	);
}
