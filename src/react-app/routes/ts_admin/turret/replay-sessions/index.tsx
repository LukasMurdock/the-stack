import {
	presetToRange,
	toLocalDatetimeValue,
	fromLocalDatetimeValue,
} from "../../../../features/turret/timeRange";
import { useDraftValue } from "@/react-app/hooks/useDraftValue";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";

import {
	Card,
	CardAction,
	CardContent,
	CardHeader,
	CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import {
	turretFeaturesMutation,
	turretFeaturesQueryOptions,
	turretReplaySessionsQueryOptions,
} from "../../../../features/turret/queries";

import {
	replaySearchSchema,
	replayPresetSchema,
} from "../../../../features/turret/session/replaySearch";
import type {
	RangePreset,
	GroupBy,
} from "../../../../features/turret/session/replaySearch";
import { ReplaySessionsList } from "../../../../features/turret/session/ReplaySessionsList";

const Route = createFileRoute("/ts_admin/turret/replay-sessions/")({
	validateSearch: replaySearchSchema,
	component: TurretReplaySessionsPage,
});

function TurretReplaySessionsPage() {
	const navigate = useNavigate();
	const search = Route.useSearch();
	// Anchor time so preset ranges don't change every render.
	const [now] = useState(() => Date.now());

	const queryClient = useQueryClient();
	const featuresQuery = useQuery(turretFeaturesQueryOptions);
	const featuresMutation = useMutation(turretFeaturesMutation(queryClient));

	const range = useMemo(() => {
		if (search.preset === "custom") {
			return { from: search.from, to: search.to };
		}
		return presetToRange(search.preset, now);
	}, [now, search.from, search.preset, search.to]);

	const sessionsQuery = useQuery(
		turretReplaySessionsQueryOptions({
			hasError: search.hasError,
			q: search.q || undefined,
			from: range.from,
			to: range.to,
			limit: search.limit,
			offset: search.offset,
		})
	);

	const { value: qInput, setValue: setQInput } = useDraftValue(
		search.q,
		search.q
	);

	function applyFilters() {
		void navigate({
			to: "/ts_admin/turret/replay-sessions",
			search: {
				...search,
				q: qInput,
				offset: 0,
			},
		});
	}

	function setGroupBy(groupBy: GroupBy) {
		void navigate({
			to: "/ts_admin/turret/replay-sessions",
			search: {
				...search,
				groupBy,
				offset: 0,
			},
		});
	}

	function setPreset(preset: RangePreset) {
		const next =
			preset === "custom"
				? { from: search.from, to: search.to }
				: presetToRange(preset, now);
		void navigate({
			to: "/ts_admin/turret/replay-sessions",
			search: {
				...search,
				preset,
				from: next.from,
				to: next.to,
				offset: 0,
			},
		});
	}

	function setHasError(hasError: boolean) {
		void navigate({
			to: "/ts_admin/turret/replay-sessions",
			search: {
				...search,
				hasError,
				offset: 0,
			},
		});
	}

	return (
		<section className="space-y-4">
			<div className="flex flex-wrap items-start justify-between gap-3">
				<div className="space-y-1">
					<h1 className="text-2xl font-semibold tracking-tight">
						Replay sessions
					</h1>
					<p className="text-sm text-muted-foreground">
						Replay sessions, errors, and request breadcrumbs.
					</p>
				</div>
				<div className="flex items-center gap-2">
					<Button
						type="button"
						variant="outline"
						onClick={() => navigate({ to: "/ts_admin/turret" })}
					>
						Dashboard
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
					<Button
						type="button"
						variant="outline"
						onClick={() =>
							navigate({ to: "/ts_admin/turret/settings" })
						}
					>
						Settings
					</Button>
				</div>
			</div>

			<Card>
				<CardHeader>
					<CardTitle>Filters</CardTitle>
					<CardAction>
						<div className="flex items-center gap-2">
							<div className="text-xs text-muted-foreground">
								Store emails
							</div>
							<Switch
								checked={
									featuresQuery.data?.features
										.storeUserEmail ?? false
								}
								onCheckedChange={(checked) =>
									featuresMutation.mutate({
										storeUserEmail: checked,
									})
								}
								disabled={
									featuresQuery.isLoading ||
									featuresMutation.isPending
								}
							/>
						</div>
					</CardAction>
				</CardHeader>
				<CardContent className="space-y-4">
					<div className="flex flex-wrap items-center gap-2">
						{replayPresetSchema.options.map((preset) => (
							<Button
								key={preset}
								variant={
									search.preset === preset
										? "default"
										: "outline"
								}
								type="button"
								onClick={() => setPreset(preset)}
							>
								{preset === "custom"
									? "Custom"
									: `Last ${preset}`}
							</Button>
						))}

						<Button
							variant={search.hasError ? "default" : "outline"}
							onClick={() => setHasError(!search.hasError)}
							type="button"
						>
							Has Error
						</Button>
					</div>

					{search.preset === "custom" ? (
						<div className="grid gap-3 md:grid-cols-2">
							<div>
								<div className="text-sm font-medium">From</div>
								<Input
									type="datetime-local"
									value={toLocalDatetimeValue(search.from)}
									onChange={(e) => {
										const nextFrom = fromLocalDatetimeValue(
											e.target.value
										);
										void navigate({
											to: "/ts_admin/turret/replay-sessions",
											search: {
												...search,
												from: nextFrom,
											},
										});
									}}
								/>
							</div>
							<div>
								<div className="text-sm font-medium">To</div>
								<Input
									type="datetime-local"
									value={toLocalDatetimeValue(search.to)}
									onChange={(e) => {
										const nextTo = fromLocalDatetimeValue(
											e.target.value
										);
										void navigate({
											to: "/ts_admin/turret/replay-sessions",
											search: {
												...search,
												to: nextTo,
											},
										});
									}}
								/>
							</div>
						</div>
					) : null}

					<div className="flex flex-wrap items-center gap-2">
						<div className="flex min-w-[240px] flex-1 flex-wrap items-center gap-2">
							<Input
								className="min-w-[220px] flex-1"
								placeholder="URL contains…"
								value={qInput}
								onChange={(e) => setQInput(e.target.value)}
								onKeyDown={(e) => {
									if (e.key === "Enter") {
										applyFilters();
									}
								}}
							/>
							<Button type="button" onClick={applyFilters}>
								Apply
							</Button>
						</div>
					</div>
				</CardContent>
			</Card>

			<Card>
				<CardHeader>
					<CardTitle>Replay sessions</CardTitle>
					<CardAction>
						<div className="flex items-center gap-2">
							<div className="text-xs text-muted-foreground">
								Group
							</div>
							<div className="flex items-center gap-1">
								<Button
									variant={
										search.groupBy === "none"
											? "default"
											: "outline"
									}
									className="h-8 px-2 text-xs"
									type="button"
									onClick={() => setGroupBy("none")}
								>
									None
								</Button>
								<Button
									variant={
										search.groupBy === "user"
											? "default"
											: "outline"
									}
									className="h-8 px-2 text-xs"
									type="button"
									onClick={() => setGroupBy("user")}
								>
									User
								</Button>
							</div>
						</div>
					</CardAction>
				</CardHeader>
				<CardContent>
					<ReplaySessionsList
						isLoading={sessionsQuery.isLoading}
						isError={sessionsQuery.isError}
						sessions={sessionsQuery.data?.sessions ?? []}
						groupBy={search.groupBy}
						onOpenSession={(id) => {
							void navigate({
								to: "/ts_admin/turret/replay-sessions/$sessionId",
								params: { sessionId: id },
							});
						}}
					/>

					{sessionsQuery.data ? (
						<div className="mt-4 flex items-center justify-between gap-3">
							<Button
								variant="outline"
								disabled={search.offset <= 0}
								onClick={() =>
									navigate({
										to: "/ts_admin/turret/replay-sessions",
										search: {
											...search,
											offset: Math.max(
												0,
												search.offset - search.limit
											),
										},
									})
								}
								type="button"
							>
								Prev
							</Button>
							<div className="text-sm text-muted-foreground">
								Showing {search.offset + 1}–
								{search.offset +
									sessionsQuery.data.sessions.length}
							</div>
							<Button
								variant="outline"
								disabled={
									sessionsQuery.data.sessions.length <
									search.limit
								}
								onClick={() =>
									navigate({
										to: "/ts_admin/turret/replay-sessions",
										search: {
											...search,
											offset:
												search.offset + search.limit,
										},
									})
								}
								type="button"
							>
								Next
							</Button>
						</div>
					) : null}
				</CardContent>
			</Card>

			<div className="text-xs text-muted-foreground">
				Tip: use Filters + Group to narrow down replay sessions quickly.
			</div>
		</section>
	);
}

export { Route };
