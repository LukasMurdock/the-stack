import {
	Empty,
	EmptyContent,
	EmptyDescription,
	EmptyHeader,
	EmptyTitle,
} from "@/components/ui/empty";
import { Badge } from "@/components/ui/badge";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@/components/ui/table";
import { formatOccurrenceChange, issuePriorityLabels } from "../issueSearch";

export type TurretIssueListRow = {
	fingerprint: string;
	title: string | null;
	sample: { message: string | null };
	status: string;
	regressedAt: number | null;
	priority: keyof typeof issuePriorityLabels;
	assigneeId: string | null;
	usersAffected: number;
	sessionsAffected: number;
	occurrences: number;
	previousOccurrences: number;
	firstSeenAt: number;
	lastSeenAt: number;
};

export function IssuesTable(props: {
	isLoading: boolean;
	isError: boolean;
	issues: Array<TurretIssueListRow>;
	rangeFrom: number | undefined;
	ownerNames: Map<string, string>;
	onOpenIssue: (fingerprint: string) => void;
}) {
	if (props.isLoading) {
		return <div className="text-sm text-muted-foreground">Loading…</div>;
	}
	if (props.isError) {
		return (
			<div className="text-sm text-destructive">
				Failed to load issues.
			</div>
		);
	}
	if (props.issues.length === 0) {
		return (
			<Empty>
				<EmptyHeader>
					<EmptyTitle>No issues found</EmptyTitle>
					<EmptyDescription>
						Try widening your time range or clearing filters.
					</EmptyDescription>
				</EmptyHeader>
				<EmptyContent />
			</Empty>
		);
	}
	return (
		<Table>
			<TableHeader>
				<TableRow>
					<TableHead>Title</TableHead>
					<TableHead>Status</TableHead>
					<TableHead>Owner</TableHead>
					<TableHead className="text-right">Users</TableHead>
					<TableHead className="text-right">
						Replay sessions
					</TableHead>
					<TableHead className="text-right">Occurrences</TableHead>
					<TableHead>First seen</TableHead>
					<TableHead>Last seen</TableHead>
				</TableRow>
			</TableHeader>
			<TableBody>
				{props.issues.map((i) => {
					const last = new Date(i.lastSeenAt).toLocaleString();
					const firstSeenInWindow =
						props.rangeFrom !== undefined &&
						i.firstSeenAt >= props.rangeFrom;
					return (
						<TableRow
							key={i.fingerprint}
							className="cursor-pointer"
							onClick={() => props.onOpenIssue(i.fingerprint)}
						>
							<TableCell className="max-w-[520px]">
								<div className="truncate font-medium">
									{i.title ??
										i.sample.message ??
										"(no title)"}
								</div>
								<div className="truncate text-xs text-muted-foreground">
									{i.fingerprint}
								</div>
							</TableCell>
							<TableCell>
								<div className="flex flex-wrap gap-1">
									<Badge
										variant={
											i.status === "open"
												? "destructive"
												: "secondary"
										}
									>
										{i.status}
									</Badge>
									{i.status === "open" &&
									i.regressedAt !== null ? (
										<Badge
											variant="destructive"
											title={`Occurred again at ${new Date(i.regressedAt).toLocaleString()} after resolution`}
										>
											regressed
										</Badge>
									) : null}
									{i.priority !== "medium" ? (
										<Badge
											variant={
												i.priority === "high"
													? "default"
													: "outline"
											}
										>
											{issuePriorityLabels[
												i.priority
											].toLowerCase()}{" "}
											priority
										</Badge>
									) : null}
								</div>
							</TableCell>
							<TableCell className="max-w-[160px] truncate text-sm">
								{i.assigneeId ? (
									(props.ownerNames.get(i.assigneeId) ??
									i.assigneeId)
								) : (
									<span className="text-muted-foreground">
										—
									</span>
								)}
							</TableCell>
							<TableCell className="text-right tabular-nums">
								{i.usersAffected.toLocaleString()}
							</TableCell>
							<TableCell className="text-right tabular-nums">
								{i.sessionsAffected.toLocaleString()}
							</TableCell>
							<TableCell className="text-right tabular-nums">
								<div>{i.occurrences.toLocaleString()}</div>
								<div
									className="text-xs text-muted-foreground"
									title={`${i.previousOccurrences.toLocaleString()} in the previous window`}
								>
									{formatOccurrenceChange(
										i.occurrences,
										i.previousOccurrences
									)}
								</div>
							</TableCell>
							<TableCell>
								<div>
									{new Date(i.firstSeenAt).toLocaleString()}
								</div>
								{firstSeenInWindow ? (
									<div className="text-xs text-muted-foreground">
										new in this window
									</div>
								) : null}
							</TableCell>
							<TableCell>{last}</TableCell>
						</TableRow>
					);
				})}
			</TableBody>
		</Table>
	);
}
