import type { z } from "zod";
import type { TurretIssuePriority } from "@/contracts/turret";
import {
	issueDetailSearchSchema,
	bucketForIssuePreset,
} from "../../../../features/turret/issueSearch";
import type { IssueRangePreset as RangePreset } from "../../../../features/turret/issueSearch";
import { presetToRange } from "../../../../features/turret/timeRange";

import { useDraftValue } from "@/react-app/hooks/useDraftValue";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";

import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";

import {
	turretIssueMutation,
	turretIssueEventsQueryOptions,
	turretIssueQueryOptions,
	turretIssueTrendQueryOptions,
	turretIssueReportsQueryOptions,
	turretFeedbackIssueMutation,
} from "../../../../features/turret/queries";
import type {
	TurretIssueReport,
	TurretIssueStatus,
} from "../../../../features/turret/queries";
import { IssueInvestigation } from "../../../../features/turret/investigation/IssueInvestigation";
import { ReportInvestigation } from "../../../../features/turret/investigation/ReportInvestigation";
import { ExportInvestigation } from "../../../../features/turret/investigation/ExportInvestigation";
import { IssueActivity } from "../../../../features/turret/investigation/IssueTracking";
import { IssueSummaryCard } from "../../../../features/turret/issues/IssueSummaryCard";
import {
	IssueOccurrencesCard,
	IssueReportsCard,
	IssueTrendCard,
} from "../../../../features/turret/issues/IssueDetailSections";

const Route = createFileRoute("/ts_admin/turret/issues/$fingerprint")({
	validateSearch: issueDetailSearchSchema,
	component: TurretIssueDetailPage,
});

function resolveSelectedReport(args: {
	selectedErrorId: string | undefined;
	requestedReportId: string | undefined;
	reports: Array<TurretIssueReport>;
}): TurretIssueReport | undefined {
	if (args.selectedErrorId) {
		return undefined;
	}
	if (args.requestedReportId) {
		return args.reports.find(
			(report) => report.id === args.requestedReportId
		);
	}
	return args.reports[0];
}

type ExportFocus = {
	event?: string;
	report?: string;
};

function resolveExportFocus(args: {
	selectedReport: TurretIssueReport | undefined;
	selectedErrorId: string | undefined;
}): ExportFocus {
	if (args.selectedReport) {
		return { report: args.selectedReport.id };
	}
	if (args.selectedErrorId) {
		return { event: args.selectedErrorId };
	}
	return {};
}

function IssueDetailHeader(props: {
	fingerprint: string;
	onBackToInbox: () => void;
	onDashboard: () => void;
	onReplaySessions: () => void;
}) {
	return (
		<div className="flex flex-wrap items-start justify-between gap-3">
			<div className="space-y-1">
				<h1 className="text-2xl font-semibold tracking-tight">Issue</h1>
				<p className="text-sm text-muted-foreground">
					{props.fingerprint}
				</p>
			</div>
			<div className="flex items-center gap-2">
				<Button
					type="button"
					variant="outline"
					onClick={props.onBackToInbox}
				>
					Back to inbox
				</Button>
				<Button
					type="button"
					variant="outline"
					onClick={props.onDashboard}
				>
					Dashboard
				</Button>
				<Button
					type="button"
					variant="outline"
					onClick={props.onReplaySessions}
				>
					Replay sessions
				</Button>
			</div>
		</div>
	);
}

function FocusedEvidenceSection(props: {
	fingerprint: string;
	selectedErrorId: string | undefined;
	representativeErrorId: string | null | undefined;
	selectedReport: TurretIssueReport | undefined;
	requestedReportId: string | undefined;
	reportsLoaded: boolean;
	position: number | undefined;
	onSelectOccurrence: (errorId: string) => void;
	onPositionChange: (ts: number) => void;
}) {
	if (props.selectedErrorId) {
		return (
			<IssueInvestigation
				fingerprint={props.fingerprint}
				errorId={props.selectedErrorId}
				isRepresentative={
					props.selectedErrorId === props.representativeErrorId
				}
				position={props.position}
				onSelectOccurrence={props.onSelectOccurrence}
				onPositionChange={props.onPositionChange}
			/>
		);
	}
	if (props.selectedReport) {
		return (
			<ReportInvestigation
				key={props.selectedReport.id}
				fingerprint={props.fingerprint}
				report={props.selectedReport}
				position={props.position}
				onPositionChange={props.onPositionChange}
			/>
		);
	}
	if (props.requestedReportId && props.reportsLoaded) {
		return (
			<Card>
				<CardContent className="text-sm text-muted-foreground">
					That report is no longer linked to this issue.
				</CardContent>
			</Card>
		);
	}
	return null;
}

function useIssueDetailQueries(
	fingerprint: string,
	search: z.output<typeof issueDetailSearchSchema>,
	now: number
) {
	const range = useMemo(
		() =>
			search.preset === "custom"
				? { from: search.from, to: search.to }
				: presetToRange(search.preset, now),
		[now, search.from, search.preset, search.to]
	);
	const issueQuery = useQuery(turretIssueQueryOptions(fingerprint));
	const reportsQuery = useQuery(turretIssueReportsQueryOptions(fingerprint));
	const trendQuery = useQuery(
		turretIssueTrendQueryOptions(fingerprint, {
			from: range.from,
			to: range.to,
			bucket: search.bucket,
		})
	);
	const eventsQuery = useQuery(
		turretIssueEventsQueryOptions(fingerprint, {
			limit: search.eventsLimit,
			offset: search.eventsOffset,
		})
	);
	const issue = issueQuery.data?.issue;
	const reports = reportsQuery.data?.reports ?? [];
	const selectedErrorId = search.report
		? undefined
		: (search.event ?? issue?.representativeErrorId ?? undefined);
	const selectedReport = resolveSelectedReport({
		selectedErrorId,
		requestedReportId: search.report,
		reports,
	});
	return {
		issueQuery,
		reportsQuery,
		trendQuery,
		eventsQuery,
		issue,
		currentDeploymentId: issueQuery.data?.currentDeploymentId ?? null,
		reports,
		selectedErrorId,
		selectedReport,
		exportFocus: resolveExportFocus({ selectedReport, selectedErrorId }),
	};
}

function TurretIssueDetailPage() {
	const navigate = useNavigate();
	const qc = useQueryClient();
	const { fingerprint } = Route.useParams();
	const search = Route.useSearch();
	const [now] = useState(() => Date.now());

	const {
		issueQuery,
		reportsQuery,
		trendQuery,
		eventsQuery,
		issue,
		currentDeploymentId,
		reports,
		selectedErrorId,
		selectedReport,
		exportFocus,
	} = useIssueDetailQueries(fingerprint, search, now);

	const linkMutation = useMutation(turretFeedbackIssueMutation(qc));

	const {
		value: titleDraft,
		setValue: setTitleDraft,
		reset: resetTitleDraft,
	} = useDraftValue(issue?.title ?? issue?.sample.message ?? "", fingerprint);

	const updateMutation = useMutation(turretIssueMutation(qc, fingerprint));

	function updateSearch(
		nextSearch: typeof search,
		options?: { replace?: boolean; resetScroll?: boolean }
	) {
		void navigate({
			to: "/ts_admin/turret/issues/$fingerprint",
			params: { fingerprint },
			search: nextSearch,
			...options,
		});
	}

	function setPreset(preset: RangePreset) {
		const next =
			preset === "custom"
				? { from: search.from, to: search.to }
				: presetToRange(preset, now);
		updateSearch({
			...search,
			preset,
			bucket: bucketForIssuePreset(preset),
			from: next.from,
			to: next.to,
		});
	}

	function saveTitle() {
		const trimmed = titleDraft.trim();
		updateMutation.mutate(
			{ title: trimmed || null },
			{ onSuccess: () => resetTitleDraft() }
		);
	}

	function setStatus(status: TurretIssueStatus) {
		updateMutation.mutate({ status });
	}

	function resolveInNextDeployment() {
		updateMutation.mutate({
			status: "resolved",
			resolveIn: "next_deployment",
		});
	}

	function setPriority(priority: TurretIssuePriority) {
		updateMutation.mutate({ priority });
	}

	function selectOccurrence(errorId: string) {
		updateSearch(
			{
				...search,
				event: errorId,
				report: undefined,
				t: undefined,
			},
			{ resetScroll: false }
		);
	}

	function selectReport(feedbackId: string) {
		updateSearch(
			{
				...search,
				event: undefined,
				report: feedbackId,
				t: undefined,
			},
			{ resetScroll: false }
		);
	}

	// Replay jumps replace history so Back leaves the issue instead of
	// replaying every position change.
	function setPosition(ts: number) {
		updateSearch(
			{ ...search, t: ts },
			{ replace: true, resetScroll: false }
		);
	}

	return (
		<section className="space-y-4">
			<IssueDetailHeader
				fingerprint={fingerprint}
				onBackToInbox={() => {
					void navigate({
						to: "/ts_admin/turret/issues",
						search: {},
					});
				}}
				onDashboard={() => {
					void navigate({ to: "/ts_admin/turret" });
				}}
				onReplaySessions={() => {
					void navigate({
						to: "/ts_admin/turret/replay-sessions",
						search: {},
					});
				}}
			/>

			<IssueSummaryCard
				fingerprint={fingerprint}
				isLoading={issueQuery.isLoading}
				isError={issueQuery.isError}
				issue={issue}
				currentDeploymentId={currentDeploymentId}
				titleDraft={titleDraft}
				setTitleDraft={setTitleDraft}
				isUpdating={updateMutation.isPending}
				updateError={
					updateMutation.isError ? updateMutation.error.message : null
				}
				onSaveTitle={saveTitle}
				onStatus={setStatus}
				onResolveInNextDeployment={resolveInNextDeployment}
				onPriority={setPriority}
				onAssign={(assigneeId) => updateMutation.mutate({ assigneeId })}
			/>

			{issue ? (
				<ExportInvestigation
					fingerprint={fingerprint}
					focus={exportFocus}
				/>
			) : null}

			<FocusedEvidenceSection
				fingerprint={fingerprint}
				selectedErrorId={selectedErrorId}
				representativeErrorId={issue?.representativeErrorId}
				selectedReport={selectedReport}
				requestedReportId={search.report}
				reportsLoaded={reportsQuery.isSuccess}
				position={search.t}
				onSelectOccurrence={selectOccurrence}
				onPositionChange={setPosition}
			/>

			{issue ? <IssueActivity fingerprint={fingerprint} /> : null}

			{reports.length > 0 ? (
				<IssueReportsCard
					reports={reports}
					selectedId={selectedReport?.id ?? null}
					pending={linkMutation.isPending}
					error={
						linkMutation.isError ? linkMutation.error.message : null
					}
					onInvestigate={selectReport}
					onUnlink={(feedbackId) =>
						linkMutation.mutate({ action: "unlink", feedbackId })
					}
				/>
			) : null}

			{/* Issues promoted from feedback may have no error occurrences. */}
			{issue?.occurrencesTotal === 0 ? null : (
				<>
					<IssueTrendCard
						preset={search.preset}
						bucket={search.bucket}
						from={search.from}
						to={search.to}
						isLoading={trendQuery.isLoading}
						isError={trendQuery.isError}
						points={trendQuery.data?.points ?? []}
						onPresetChange={setPreset}
						onFromChange={(nextFrom) =>
							updateSearch({ ...search, from: nextFrom })
						}
						onToChange={(nextTo) =>
							updateSearch({ ...search, to: nextTo })
						}
					/>

					<IssueOccurrencesCard
						isLoading={eventsQuery.isLoading}
						isError={eventsQuery.isError}
						events={eventsQuery.data?.events ?? []}
						selectedErrorId={selectedErrorId}
						eventsOffset={search.eventsOffset}
						eventsLimit={search.eventsLimit}
						onSelectOccurrence={selectOccurrence}
						onOffsetChange={(eventsOffset) =>
							updateSearch({ ...search, eventsOffset })
						}
					/>
				</>
			)}
		</section>
	);
}

export { Route };
