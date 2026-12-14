import { turretIssuePrioritySchema } from "@/contracts/turret";
import type { TurretIssuePriority } from "@/contracts/turret";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@/components/ui/table";
import { issuePriorityLabels } from "../issueSearch";
import {
	IssueLinks,
	IssueOwner,
	IssueRecovery,
} from "../investigation/IssueTracking";
import type { TurretIssueStatus } from "../queries";

export type TurretIssueDetail = {
	status: TurretIssueStatus;
	regressedAt: number | null;
	resolvedAt: number | null;
	resolvedInVersionId: string | null;
	priority: TurretIssuePriority;
	assigneeId: string | null;
	title: string | null;
	sample: { message: string | null };
	firstSeenAt: number;
	lastSeenAt: number;
	occurrencesTotal: number;
	reportsTotal: number;
	usersAffectedTotal: number;
	sessionsAffectedTotal: number;
	links: Array<{ id: string; url: string }>;
	deployments: Array<{
		deploymentId: string | null;
		occurrences: number;
		firstSeenAt: number;
		lastSeenAt: number;
	}>;
};

function shortDeployment(id: string) {
	return id.slice(0, 8);
}

function IssueStatusControls(props: {
	status: TurretIssueStatus;
	resolvedInNextDeployment: boolean;
	canResolveInNextDeployment: boolean;
	disabled: boolean;
	onStatus: (status: TurretIssueStatus) => void;
	onResolveInNextDeployment: () => void;
}) {
	const resolved = props.status === "resolved";
	const buttons = [
		{
			label: "Open",
			active: props.status === "open",
			onClick: () => props.onStatus("open"),
		},
		{
			label: "Resolved",
			active: resolved && !props.resolvedInNextDeployment,
			onClick: () => props.onStatus("resolved"),
		},
		{
			label: "Resolved in next deployment",
			active: resolved && props.resolvedInNextDeployment,
			onClick: props.onResolveInNextDeployment,
			unavailable: !props.canResolveInNextDeployment,
		},
		{
			label: "Ignored",
			active: props.status === "ignored",
			onClick: () => props.onStatus("ignored"),
		},
	];
	return (
		<>
			{buttons.map((button) => (
				<Button
					key={button.label}
					variant={button.active ? "default" : "outline"}
					type="button"
					aria-pressed={button.active}
					disabled={props.disabled || button.unavailable}
					title={
						button.unavailable
							? "This runtime doesn't report its deployment."
							: undefined
					}
					onClick={button.onClick}
				>
					{button.label}
				</Button>
			))}
		</>
	);
}

function IssueDeployments(props: {
	deployments: TurretIssueDetail["deployments"];
	currentDeploymentId: string | null;
	resolvedInVersionId: string | null;
}) {
	if (props.deployments.length === 0) {
		return null;
	}
	return (
		<div className="space-y-1">
			<div className="text-xs text-muted-foreground">
				Occurrences by deployment
			</div>
			<Table>
				<TableHeader>
					<TableRow>
						<TableHead>Deployment</TableHead>
						<TableHead className="text-right">
							Occurrences
						</TableHead>
						<TableHead>First seen</TableHead>
						<TableHead>Last seen</TableHead>
					</TableRow>
				</TableHeader>
				<TableBody>
					{props.deployments.map((d) => (
						<TableRow key={d.deploymentId ?? "unknown"}>
							<TableCell>
								<div className="flex flex-wrap items-center gap-2">
									<span
										className="font-mono text-xs"
										title={d.deploymentId ?? undefined}
									>
										{d.deploymentId
											? shortDeployment(d.deploymentId)
											: "Unknown"}
									</span>
									{d.deploymentId &&
									d.deploymentId ===
										props.currentDeploymentId ? (
										<Badge variant="outline">current</Badge>
									) : null}
									{d.deploymentId &&
									d.deploymentId ===
										props.resolvedInVersionId ? (
										<Badge variant="secondary">
											fix pending
										</Badge>
									) : null}
								</div>
							</TableCell>
							<TableCell className="text-right tabular-nums">
								{d.occurrences.toLocaleString()}
							</TableCell>
							<TableCell>
								{new Date(d.firstSeenAt).toLocaleString()}
							</TableCell>
							<TableCell>
								{new Date(d.lastSeenAt).toLocaleString()}
							</TableCell>
						</TableRow>
					))}
				</TableBody>
			</Table>
		</div>
	);
}

function IssueResolution(props: {
	status: TurretIssueStatus;
	resolvedAt: number | null;
	regressedAt: number | null;
	resolvedInVersionId: string | null;
}) {
	if (props.status === "open" && props.regressedAt !== null) {
		return (
			<div className="rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm">
				<span className="font-medium">Regressed.</span> It occurred
				again at {new Date(props.regressedAt).toLocaleString()}
				{props.resolvedAt !== null
					? ` after being resolved at ${new Date(props.resolvedAt).toLocaleString()}`
					: ""}
				. Resolve it again once the fix is deployed.
			</div>
		);
	}
	if (props.status === "resolved") {
		return (
			<div className="text-sm text-muted-foreground">
				Resolved
				{props.resolvedAt !== null
					? ` at ${new Date(props.resolvedAt).toLocaleString()}`
					: ""}
				.{" "}
				{props.resolvedInVersionId
					? `Occurrences from deployment ${shortDeployment(props.resolvedInVersionId)} are expected until the fix ships; an occurrence from any other deployment reopens this issue as regressed.`
					: "A later occurrence reopens this issue as regressed."}{" "}
				An absence of new occurrences doesn&apos;t confirm the fix
				unless the affected flow has been used since.
			</div>
		);
	}
	return null;
}

function IssueSummaryBody(props: {
	fingerprint: string;
	isLoading: boolean;
	isError: boolean;
	issue: TurretIssueDetail | undefined;
	currentDeploymentId: string | null;
	titleDraft: string;
	setTitleDraft: (value: string) => void;
	isUpdating: boolean;
	updateError: string | null;
	onSaveTitle: () => void;
	onStatus: (status: TurretIssueStatus) => void;
	onResolveInNextDeployment: () => void;
	onPriority: (priority: TurretIssuePriority) => void;
	onAssign: (assigneeId: string | null) => void;
}) {
	if (props.isLoading) {
		return <div className="text-sm text-muted-foreground">Loading…</div>;
	}
	if (props.isError) {
		return (
			<div className="text-sm text-destructive">
				Failed to load issue.
			</div>
		);
	}
	if (!props.issue) {
		return (
			<div className="text-sm text-muted-foreground">
				Not found (may have expired).
			</div>
		);
	}
	const { issue } = props;
	return (
		<>
			<div className="flex flex-wrap items-center gap-2">
				<Badge
					variant={
						issue.status === "open" ? "destructive" : "secondary"
					}
				>
					{issue.status}
				</Badge>
				{issue.status === "open" && issue.regressedAt !== null ? (
					<Badge variant="destructive">regressed</Badge>
				) : null}
				<IssueStatusControls
					status={issue.status}
					resolvedInNextDeployment={
						issue.resolvedInVersionId !== null
					}
					canResolveInNextDeployment={
						props.currentDeploymentId !== null
					}
					disabled={props.isUpdating}
					onStatus={props.onStatus}
					onResolveInNextDeployment={props.onResolveInNextDeployment}
				/>
			</div>

			<div className="flex flex-wrap items-center gap-2">
				<span className="text-xs text-muted-foreground">Priority</span>
				{turretIssuePrioritySchema.options.map((priority) => (
					<Button
						key={priority}
						size="sm"
						variant={
							issue.priority === priority ? "default" : "outline"
						}
						type="button"
						aria-pressed={issue.priority === priority}
						disabled={props.isUpdating}
						onClick={() => props.onPriority(priority)}
					>
						{issuePriorityLabels[priority]}
					</Button>
				))}
			</div>
			<IssueOwner
				assigneeId={issue.assigneeId}
				disabled={props.isUpdating}
				onAssign={props.onAssign}
			/>
			{props.updateError ? (
				<div className="text-sm text-destructive">
					{props.updateError}
				</div>
			) : null}

			<div className="grid gap-3 md:grid-cols-2">
				<div className="space-y-1">
					<div className="text-xs text-muted-foreground">Title</div>
					<div className="flex flex-wrap items-center gap-2">
						<Input
							disabled={props.isUpdating}
							value={props.titleDraft}
							onChange={(e) =>
								props.setTitleDraft(e.target.value)
							}
							className="min-w-[260px] flex-1"
						/>
						<Button
							type="button"
							disabled={
								props.isUpdating ||
								props.titleDraft.trim() ===
									(
										issue.title ??
										issue.sample.message ??
										""
									).trim()
							}
							onClick={props.onSaveTitle}
						>
							Save
						</Button>
					</div>
				</div>
				<div className="space-y-1">
					<div className="text-xs text-muted-foreground">Stats</div>
					<div className="text-sm">
						<div>
							<span className="text-muted-foreground">
								First seen:
							</span>{" "}
							{new Date(issue.firstSeenAt).toLocaleString()}
						</div>
						<div>
							<span className="text-muted-foreground">
								Last seen:
							</span>{" "}
							{new Date(issue.lastSeenAt).toLocaleString()}
						</div>
						<div>
							<span className="text-muted-foreground">
								Occurrences:
							</span>{" "}
							{issue.occurrencesTotal.toLocaleString()}
						</div>
						<div>
							<span className="text-muted-foreground">
								Reports:
							</span>{" "}
							{issue.reportsTotal.toLocaleString()}
						</div>
						<div>
							<span className="text-muted-foreground">
								Users affected:
							</span>{" "}
							{issue.usersAffectedTotal.toLocaleString()}
						</div>
						<div>
							<span className="text-muted-foreground">
								Replay sessions:
							</span>{" "}
							{issue.sessionsAffectedTotal.toLocaleString()}
						</div>
					</div>
				</div>
			</div>

			<IssueResolution
				status={issue.status}
				resolvedAt={issue.resolvedAt}
				regressedAt={issue.regressedAt}
				resolvedInVersionId={issue.resolvedInVersionId}
			/>

			<IssueRecovery fingerprint={props.fingerprint} />

			<IssueLinks fingerprint={props.fingerprint} links={issue.links} />

			<IssueDeployments
				deployments={issue.deployments}
				currentDeploymentId={props.currentDeploymentId}
				resolvedInVersionId={
					issue.status === "resolved"
						? issue.resolvedInVersionId
						: null
				}
			/>

			<div className="text-xs text-muted-foreground">
				Counts reflect retained events. Replay-session-bound events
				expire with replay session retention; non-replay-session worker
				events expire after 24h.
			</div>
		</>
	);
}

export function IssueSummaryCard(props: {
	fingerprint: string;
	isLoading: boolean;
	isError: boolean;
	issue: TurretIssueDetail | undefined;
	currentDeploymentId: string | null;
	titleDraft: string;
	setTitleDraft: (value: string) => void;
	isUpdating: boolean;
	updateError: string | null;
	onSaveTitle: () => void;
	onStatus: (status: TurretIssueStatus) => void;
	onResolveInNextDeployment: () => void;
	onPriority: (priority: TurretIssuePriority) => void;
	onAssign: (assigneeId: string | null) => void;
}) {
	return (
		<Card>
			<CardHeader>
				<CardTitle>Summary</CardTitle>
			</CardHeader>
			<CardContent className="space-y-3">
				<IssueSummaryBody {...props} />
			</CardContent>
		</Card>
	);
}
