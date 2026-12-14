import { useMemo } from "react";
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
import type { GroupBy } from "./replaySearch";

export type ReplaySessionRow = {
	sessionId: string;
	userId: string;
	userEmail: string | null;
	journeyId: string | null;
	workerVersionTag: string | null;
	startedAt: string;
	captureBlocked: boolean;
	captureBlockedReason: string | null;
	initialUrl: string | null;
	lastUrl: string | null;
	hasError: boolean;
	chunkCount: number;
	country?: string | null;
	colo?: string | null;
};

function GroupedReplaySessions(props: {
	sessions: Array<ReplaySessionRow>;
	onOpenSession: (id: string) => void;
}) {
	const groups = useMemo(() => {
		const map = new Map<string, Array<ReplaySessionRow>>();
		for (const s of props.sessions) {
			const key = s.userId;
			const list = map.get(key) ?? [];
			list.push(s);
			map.set(key, list);
		}
		// newest-first inside each group
		for (const list of map.values()) {
			list.sort(
				(a, b) =>
					new Date(b.startedAt).getTime() -
					new Date(a.startedAt).getTime()
			);
		}
		return Array.from(map.entries()).sort((a, b) => {
			const aTs = new Date(a[1][0]?.startedAt ?? 0).getTime();
			const bTs = new Date(b[1][0]?.startedAt ?? 0).getTime();
			return bTs - aTs;
		});
	}, [props.sessions]);

	return (
		<div className="rounded-md border">
			{groups.length === 0 ? (
				<div className="p-4 text-sm text-muted-foreground">
					No replay sessions
				</div>
			) : (
				<div className="divide-y">
					{groups.map(([userId, sessions]) => {
						const key = String(userId);
						const display = sessions[0]?.userEmail ?? key;
						return (
							<details key={key} className="group">
								<summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 text-sm">
									<div className="min-w-0">
										<div className="truncate font-medium">
											{display}
										</div>
										<div className="truncate text-xs text-muted-foreground">
											{key}
										</div>
									</div>
									<div className="flex items-center gap-2">
										{sessions.some(
											(s) => s.captureBlocked
										) ? (
											<Badge variant="outline">
												capture blocked
											</Badge>
										) : null}
										{sessions.some((s) => s.hasError) ? (
											<Badge variant="destructive">
												error
											</Badge>
										) : null}
										<div className="shrink-0 text-xs text-muted-foreground">
											{sessions.length} replay session
											{sessions.length === 1 ? "" : "s"}
										</div>
									</div>
								</summary>
								<div className="border-t bg-muted/20">
									<table className="w-full text-sm">
										<thead>
											<tr className="text-muted-foreground">
												<th className="px-4 py-2 text-left font-medium">
													Started
												</th>
												<th className="px-4 py-2 text-left font-medium">
													Build tag
												</th>
												<th className="px-4 py-2 text-left font-medium">
													URL
												</th>
												<th className="px-4 py-2 text-left font-medium">
													Errors
												</th>
												<th className="px-4 py-2 text-left font-medium">
													Chunks
												</th>
											</tr>
										</thead>
										<tbody>
											{sessions.map((s) => {
												const started = new Date(
													s.startedAt
												);
												return (
													<tr
														key={s.sessionId}
														className="cursor-pointer border-t hover:bg-background"
														onClick={() =>
															props.onOpenSession(
																s.sessionId
															)
														}
													>
														<td className="px-4 py-2">
															<div className="font-medium">
																{started.toLocaleString()}
															</div>
															<div className="text-xs text-muted-foreground">
																{s.sessionId.slice(
																	0,
																	8
																)}
																…
															</div>
														</td>
														<td className="max-w-[160px] truncate px-4 py-2 text-xs">
															{s.workerVersionTag ??
																"-"}
														</td>
														<td className="max-w-[520px] truncate px-4 py-2">
															{s.lastUrl ??
																s.initialUrl ??
																"(unknown)"}
														</td>
														<td className="px-4 py-2">
															{s.hasError ? (
																<span className="inline-flex rounded bg-destructive px-2 py-0.5 text-xs text-destructive-foreground">
																	yes
																</span>
															) : (
																<span className="inline-flex rounded bg-secondary px-2 py-0.5 text-xs text-secondary-foreground">
																	no
																</span>
															)}
														</td>
														<td className="px-4 py-2">
															{s.chunkCount}
														</td>
													</tr>
												);
											})}
										</tbody>
									</table>
								</div>
							</details>
						);
					})}
				</div>
			)}
		</div>
	);
}

export function ReplaySessionsList(props: {
	isLoading: boolean;
	isError: boolean;
	sessions: Array<ReplaySessionRow>;
	groupBy: GroupBy;
	onOpenSession: (id: string) => void;
}) {
	if (props.isLoading) {
		return <div className="text-sm text-muted-foreground">Loading…</div>;
	}
	if (props.isError) {
		return (
			<div className="text-sm text-destructive">
				Failed to load replay sessions.
			</div>
		);
	}
	if (props.sessions.length === 0) {
		return (
			<Empty>
				<EmptyHeader>
					<EmptyTitle>No replay sessions found</EmptyTitle>
					<EmptyDescription>
						Try widening your time range or clearing filters.
					</EmptyDescription>
				</EmptyHeader>
				<EmptyContent />
			</Empty>
		);
	}
	if (props.groupBy === "user") {
		return (
			<GroupedReplaySessions
				sessions={props.sessions}
				onOpenSession={props.onOpenSession}
			/>
		);
	}
	return (
		<Table>
			<TableHeader>
				<TableRow>
					<TableHead>Started</TableHead>
					<TableHead>User</TableHead>
					<TableHead>Journey</TableHead>
					<TableHead>Build tag</TableHead>
					<TableHead>URL</TableHead>
					<TableHead>Errors</TableHead>
					<TableHead>Chunks</TableHead>
					<TableHead>Location</TableHead>
				</TableRow>
			</TableHeader>
			<TableBody>
				{props.sessions.map((s) => {
					const started = new Date(s.startedAt);
					return (
						<TableRow
							key={s.sessionId}
							className="cursor-pointer"
							onClick={() => props.onOpenSession(s.sessionId)}
						>
							<TableCell>
								<div className="font-medium">
									{started.toLocaleString()}
								</div>
								<div className="text-xs text-muted-foreground">
									{s.sessionId.slice(0, 8)}…
								</div>
							</TableCell>
							<TableCell className="max-w-[220px]">
								<div className="truncate font-medium">
									{s.userEmail ?? s.userId}
								</div>
								{s.userEmail ? (
									<div className="truncate text-xs text-muted-foreground">
										{s.userId}
									</div>
								) : (
									<div className="truncate text-xs text-muted-foreground">
										(email storage disabled)
									</div>
								)}
							</TableCell>
							<TableCell className="max-w-[160px]">
								{s.journeyId ? (
									<span className="truncate text-xs text-muted-foreground">
										{s.journeyId.slice(0, 8)}…
									</span>
								) : (
									<span className="text-xs text-muted-foreground">
										-
									</span>
								)}
							</TableCell>
							<TableCell className="max-w-[160px] truncate text-xs">
								{s.workerVersionTag ?? "-"}
							</TableCell>
							<TableCell className="max-w-[360px] truncate">
								{s.lastUrl ?? s.initialUrl ?? "(unknown)"}
							</TableCell>
							<TableCell>
								{s.hasError ? (
									<Badge variant="destructive">yes</Badge>
								) : (
									<Badge variant="secondary">no</Badge>
								)}
							</TableCell>
							<TableCell>{s.chunkCount}</TableCell>
							<TableCell>
								<span className="text-sm">
									{[s.country, s.colo]
										.filter(Boolean)
										.join(" /") || "-"}
								</span>
							</TableCell>
						</TableRow>
					);
				})}
			</TableBody>
		</Table>
	);
}
