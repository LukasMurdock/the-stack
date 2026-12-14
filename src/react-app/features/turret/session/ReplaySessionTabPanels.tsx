import { z } from "zod";
import { Button } from "@/components/ui/button";
import { CLOUDFLARE_TRACES_URL } from "../cloudflareTraces";
import type {
	TurretReplaySessionError,
	TurretReplaySessionFeedback,
	TurretRequestBreadcrumb,
	TurretRequestSpan,
} from "../queries";
import { RequestBreadcrumbRow } from "./RequestBreadcrumbRow";
import { formatConsolePayload } from "./useReplayPlayer";
import type { ReplayConsoleItem } from "./useReplayPlayer";

const extraRaySchema = z.object({ ray_id: z.string() });

function parseRayId(input: string | null): string | null {
	if (!input) {
		return null;
	}
	try {
		const parsed = extraRaySchema.safeParse(JSON.parse(input));
		return parsed.success ? parsed.data.ray_id : null;
	} catch {
		return null;
	}
}

export type ReplaySessionMeta = {
	startedAt: string;
	lastUrl: string | null;
	initialUrl: string | null;
	journeyId: string | null;
	chunkCount: number;
	hasError: boolean;
	country: string | null;
	colo: string | null;
};

export function MetaTabBody(props: {
	isLoading: boolean;
	isError: boolean;
	session: ReplaySessionMeta | undefined;
	chunkIndexCount: number;
}) {
	if (props.isLoading) {
		return <div className="text-muted-foreground">Loading…</div>;
	}
	if (props.isError) {
		return <div className="text-destructive">Failed to load metadata</div>;
	}
	if (!props.session) {
		return <div className="text-muted-foreground">No data</div>;
	}
	const { session } = props;
	return (
		<>
			<div>
				<span className="text-muted-foreground">Started:</span>{" "}
				{new Date(session.startedAt).toLocaleString()}
			</div>
			<div>
				<span className="text-muted-foreground">URL:</span>{" "}
				{session.lastUrl ?? session.initialUrl ?? "-"}
			</div>
			<div className="flex flex-wrap items-center gap-2">
				<div>
					<span className="text-muted-foreground">Journey:</span>{" "}
					{session.journeyId ?? "-"}
				</div>
			</div>
			<div>
				<span className="text-muted-foreground">Chunks:</span>{" "}
				{session.chunkCount}
			</div>
			<div>
				<span className="text-muted-foreground">Errors:</span>{" "}
				{session.hasError ? "yes" : "no"}
			</div>
			<div>
				<span className="text-muted-foreground">Location:</span>{" "}
				{[session.country, session.colo].filter(Boolean).join(" /") ||
					"-"}
			</div>
			<div className="pt-2 text-muted-foreground">
				Chunk index loaded: {props.chunkIndexCount}
			</div>
		</>
	);
}

export function ErrorsTabBody(props: {
	isLoading: boolean;
	isError: boolean;
	errors: Array<TurretReplaySessionError>;
	replayReady: boolean;
	onSeek: (ts: number) => void;
}) {
	if (props.isLoading) {
		return <div className="text-sm text-muted-foreground">Loading…</div>;
	}
	if (props.isError) {
		return (
			<div className="text-sm text-destructive">
				Failed to load errors
			</div>
		);
	}
	if (props.errors.length === 0) {
		return (
			<div className="text-sm text-muted-foreground">
				No errors for this replay session.
			</div>
		);
	}
	return (
		<div className="space-y-2">
			{props.errors.map((e) => {
				const ts = new Date(e.ts).getTime();
				const expiresLabel = e.expiresAt
					? new Date(e.expiresAt).toLocaleString()
					: "legacy (no ttl)";
				const rayId = parseRayId(e.extraJson);
				return (
					<div key={e.id} className="rounded-md border bg-card p-3">
						<div className="flex flex-wrap items-start justify-between gap-3">
							<div className="min-w-0">
								<div className="text-sm font-medium">
									{e.message ?? "Error"}
								</div>
								<div className="mt-1 text-xs text-muted-foreground">
									{e.source} · {new Date(ts).toLocaleString()}
								</div>
								<div className="mt-1 text-xs text-muted-foreground">
									Expires: {expiresLabel}
									{e.fingerprint
										? ` · fp ${e.fingerprint}`
										: ""}
								</div>
								{rayId ? (
									<div className="mt-1 text-xs text-muted-foreground">
										ray {rayId}
									</div>
								) : null}
							</div>
							<div className="flex items-center gap-2">
								{rayId ? (
									<>
										<button
											type="button"
											className="rounded-md border px-2.5 py-1 text-xs"
											onClick={() => {
												try {
													void navigator.clipboard.writeText(
														rayId
													);
												} catch {
													// ignore
												}
											}}
										>
											Copy ray
										</button>
										<a
											href={CLOUDFLARE_TRACES_URL}
											target="_blank"
											rel="noreferrer"
											className="rounded-md border px-2.5 py-1 text-xs"
											title="Open Cloudflare Traces (search by ray id)"
										>
											Trace
										</a>
									</>
								) : null}
								<button
									type="button"
									className="rounded-md border px-2.5 py-1 text-xs"
									disabled={!props.replayReady}
									onClick={() => props.onSeek(ts)}
								>
									Jump
								</button>
							</div>
						</div>
						{e.stack ? (
							<details className="mt-3 text-xs">
								<summary className="cursor-pointer select-none text-muted-foreground">
									Stack
								</summary>
								<pre className="mt-2 max-h-64 overflow-auto rounded-md bg-muted p-3 text-[11px] leading-snug">
									{e.stack}
								</pre>
							</details>
						) : null}
					</div>
				);
			})}
		</div>
	);
}

export function FeedbackTabBody(props: {
	isLoading: boolean;
	isError: boolean;
	feedback: Array<TurretReplaySessionFeedback>;
	replayReady: boolean;
	onSeek: (ts: number) => void;
	onOpenAllFeedback: () => void;
}) {
	if (props.isLoading) {
		return <div className="text-sm text-muted-foreground">Loading…</div>;
	}
	if (props.isError) {
		return (
			<div className="text-sm text-destructive">
				Failed to load feedback
			</div>
		);
	}
	if (props.feedback.length === 0) {
		return (
			<div className="text-sm text-muted-foreground">
				No feedback for this replay session.
			</div>
		);
	}
	return (
		<div className="space-y-2">
			{props.feedback.map((f) => (
				<div key={f.id} className="rounded-md border bg-card p-3">
					<div className="flex flex-wrap items-start justify-between gap-3">
						<div className="min-w-0">
							<div className="text-sm font-medium">
								{f.message}
							</div>
							<div className="mt-1 text-xs text-muted-foreground">
								{f.kind} · {f.status} ·{" "}
								{new Date(f.ts).toLocaleString()}
							</div>
							{f.contact ? (
								<div className="mt-1 text-xs text-muted-foreground">
									contact: {f.contact}
								</div>
							) : null}
							{f.url ? (
								<div
									className="mt-1 truncate text-xs text-muted-foreground"
									title={f.url}
								>
									{f.url}
								</div>
							) : null}
						</div>
						<div className="flex items-center gap-2">
							<button
								type="button"
								className="rounded-md border px-2.5 py-1 text-xs"
								disabled={!props.replayReady}
								onClick={() => props.onSeek(f.ts)}
							>
								Jump
							</button>
							<Button
								type="button"
								variant="outline"
								onClick={props.onOpenAllFeedback}
							>
								All feedback
							</Button>
						</div>
					</div>
				</div>
			))}
		</div>
	);
}

export function ConsoleTabBody(props: {
	replayReady: boolean;
	consoleItems: Array<ReplayConsoleItem>;
	onSeek: (ts: number) => void;
}) {
	if (!props.replayReady) {
		return (
			<div className="text-sm text-muted-foreground">
				Load the replay to view console output.
			</div>
		);
	}
	if (props.consoleItems.length === 0) {
		return (
			<div className="text-sm text-muted-foreground">
				No console entries found.
			</div>
		);
	}
	return (
		<div className="space-y-2">
			{props.consoleItems.map((item, idx) => {
				const ts = item.timestamp;
				return (
					<div
						key={`${ts}-${idx}`}
						className="rounded-md border bg-card p-3"
					>
						<div className="flex flex-wrap items-start justify-between gap-3">
							<div className="min-w-0">
								<div className="text-sm font-medium">
									<span className="mr-2 rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
										{item.level}
									</span>
									{formatConsolePayload(item.payload)}
								</div>
								<div className="mt-1 text-xs text-muted-foreground">
									{new Date(ts).toLocaleString()}
								</div>
							</div>
							<div className="flex items-center gap-2">
								<details className="text-xs">
									<summary className="cursor-pointer select-none text-muted-foreground">
										Trace
									</summary>
									{item.trace.length > 0 ? (
										<pre className="mt-2 max-h-64 overflow-auto rounded-md bg-muted p-2 text-[11px] leading-snug">
											{item.trace.join("\n")}
										</pre>
									) : (
										<div className="mt-2 text-muted-foreground">
											No trace
										</div>
									)}
								</details>
								<button
									type="button"
									className="rounded-md border px-2.5 py-1 text-xs"
									disabled={!props.replayReady}
									onClick={() => props.onSeek(ts)}
								>
									Jump
								</button>
							</div>
						</div>
					</div>
				);
			})}
		</div>
	);
}

export function PerfTabBody(props: {
	breadcrumbsLoading: boolean;
	breadcrumbsError: boolean;
	breadcrumbs: Array<TurretRequestBreadcrumb>;
	spansLoading: boolean;
	spansError: boolean;
	spansByBreadcrumbId: Record<string, Array<TurretRequestSpan>>;
	spansHasMore: boolean;
	breadcrumbsOffset: number;
	breadcrumbsLimit: number;
	setBreadcrumbsOffset: (offset: number) => void;
	replayReady: boolean;
	onSeek: (ts: number) => void;
}) {
	if (props.breadcrumbsLoading) {
		return <div className="text-sm text-muted-foreground">Loading…</div>;
	}
	if (props.breadcrumbsError) {
		return (
			<div className="text-sm text-destructive">
				Failed to load breadcrumbs
			</div>
		);
	}
	if (props.breadcrumbs.length === 0) {
		return (
			<div className="text-sm text-muted-foreground">
				No requests recorded for this replay session.
			</div>
		);
	}
	if (props.spansError) {
		return (
			<div className="text-sm text-destructive">Failed to load spans</div>
		);
	}
	if (props.spansLoading) {
		return (
			<div className="text-sm text-muted-foreground">Loading spans…</div>
		);
	}
	return (
		<div className="space-y-2">
			{props.breadcrumbs.map((b) => {
				const ts = new Date(b.ts).getTime();
				const spans = props.spansByBreadcrumbId[b.id] ?? [];
				return (
					<RequestBreadcrumbRow
						key={b.id}
						breadcrumb={b}
						ts={ts}
						spans={spans}
						replay={{
							ready: props.replayReady,
							onJump: props.onSeek,
						}}
					/>
				);
			})}
			<div className="flex items-center justify-between pt-2">
				<div className="text-xs text-muted-foreground">
					Offset {props.breadcrumbsOffset} · Showing{" "}
					{props.breadcrumbs.length} · Limit {props.breadcrumbsLimit}
					{props.spansHasMore ? " · spans truncated" : ""}
				</div>
				<div className="flex items-center gap-2">
					<button
						type="button"
						className="rounded-md border px-2.5 py-1 text-xs"
						disabled={props.breadcrumbsOffset === 0}
						onClick={() =>
							props.setBreadcrumbsOffset(
								Math.max(
									0,
									props.breadcrumbsOffset -
										props.breadcrumbsLimit
								)
							)
						}
					>
						Prev
					</button>
					<button
						type="button"
						className="rounded-md border px-2.5 py-1 text-xs"
						disabled={
							props.breadcrumbs.length < props.breadcrumbsLimit
						}
						onClick={() =>
							props.setBreadcrumbsOffset(
								props.breadcrumbsOffset + props.breadcrumbsLimit
							)
						}
					>
						Next
					</button>
				</div>
			</div>
		</div>
	);
}
