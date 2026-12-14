import { sql } from "drizzle-orm";
import { z } from "zod";
import type { TurretDb } from "../../bindings/d1/turret/db";
import type { turretRequestSpans } from "../../bindings/d1/turret/schema";
import {
	TURRET_NEARBY_AFTER_MS,
	TURRET_NEARBY_BEFORE_MS,
	TURRET_REPLAY_LEAD_MS,
} from "../../contracts/turret-investigation-export";
import type { TurretInvestigationExport } from "../../contracts/turret-investigation-export";
import { readRecovery } from "./recovery";

const TIMELINE_REQUESTS_MAX = 50;
const TIMELINE_ERRORS_MAX = 50;
const TIMELINE_REPORTS_MAX = 20;
const REPORTS_MAX = 20;
const NOTES_MAX = 50;
// User-provided text is bounded so one report can't dominate the export.
const REPORT_TEXT_MAX = 1000;
const TIMELINE_TEXT_MAX = 300;

const noteDetailSchema = z.object({ body: z.string() });

function clip(text: string, max: number) {
	return text.length > max ? `${text.slice(0, max)}…` : text;
}

type IssueDetail = {
	fingerprint: string;
	title: string | null;
	status: string;
	priority: string;
	resolvedAt: number | null;
	resolvedInVersionId: string | null;
	regressedAt: number | null;
	firstSeenAt: number;
	lastSeenAt: number;
	occurrencesTotal: number;
	reportsTotal: number;
	sessionsAffectedTotal: number;
	usersAffectedTotal: number;
	deployments: Array<{
		deploymentId: string | null;
		occurrences: number;
		firstSeenAt: number;
		lastSeenAt: number;
	}>;
	links: Array<{ url: string }>;
};

type RequestSpanSummary = Pick<
	typeof turretRequestSpans.$inferSelect,
	"kind" | "durationMs" | "sqlShape" | "errorMessage"
>;

type OccurrenceContext = {
	occurrence: {
		id: string;
		sessionId: string | null;
		ts: number;
		source: string;
		message: string | null;
		stack: string | null;
		replayAvailable: boolean;
		correlation: {
			requestId: string | null;
			rayId: string | null;
			workerVersion: string | null;
			route: string | null;
			status: number | null;
		};
	};
	request: {
		id: string;
		method: string;
		path: string;
		status: number;
		durationMs: number;
		requestId: string;
		rayId: string | null;
		d1QueriesCount: number;
		d1QueriesTimeMs: number;
		d1RowsRead: number;
		d1RowsWritten: number;
		d1ErrorsCount: number;
	} | null;
	requestSpans: Array<RequestSpanSummary>;
};

type Report = {
	id: string;
	sessionId: string;
	ts: number;
	kind: string;
	message: string;
	url: string | null;
	replayAvailable: boolean;
};

type ExportFocus =
	| { kind: "error"; context: OccurrenceContext }
	| { kind: "report"; report: Report }
	| null;

type FocusMetadata = {
	focusTs: number | null;
	sessionId: string | null;
	replayAvailable: boolean;
	focusSearch: Record<string, string>;
	focusId: string | null;
	request: OccurrenceContext["request"];
};

function extractFocusMetadata(focus: ExportFocus): FocusMetadata {
	if (focus === null) {
		return {
			focusTs: null,
			sessionId: null,
			replayAvailable: false,
			focusSearch: {},
			focusId: null,
			request: null,
		};
	}
	if (focus.kind === "error") {
		return {
			focusTs: focus.context.occurrence.ts,
			sessionId: focus.context.occurrence.sessionId,
			replayAvailable: focus.context.occurrence.replayAvailable,
			focusSearch: { event: focus.context.occurrence.id },
			focusId: focus.context.occurrence.id,
			request: focus.context.request,
		};
	}
	return {
		focusTs: focus.report.ts,
		sessionId: focus.report.sessionId,
		replayAvailable: focus.report.replayAvailable,
		focusSearch: { report: focus.report.id },
		focusId: focus.report.id,
		request: null,
	};
}

type TimelineRequestRow = {
	id: string;
	ts: number;
	method: string;
	path: string;
	status: number;
	durationMs: number;
	d1QueriesCount: number;
	d1QueriesTimeMs: number;
};

type TimelineErrorRow = {
	id: string;
	ts: number;
	source: string;
	message: string | null;
	fingerprint: string | null;
};

type TimelineReportRow = {
	id: string;
	ts: number;
	kind: string;
	message: string;
};

async function loadSessionTimelineRows(
	db: TurretDb,
	sessionId: string | null,
	window: { from: number; to: number } | null
): Promise<{
	requests: Array<TimelineRequestRow>;
	errors: Array<TimelineErrorRow>;
	sessionReports: Array<TimelineReportRow>;
}> {
	if (sessionId === null || window === null) {
		return { requests: [], errors: [], sessionReports: [] };
	}
	const [requests, errors, sessionReports] = await Promise.all([
		db.all<TimelineRequestRow>(sql`
			SELECT id, ts, method, path, status, duration_ms AS durationMs,
				d1_queries_count AS d1QueriesCount,
				d1_queries_time_ms AS d1QueriesTimeMs
			FROM turret_request_breadcrumbs
			WHERE session_id = ${sessionId}
				AND ts >= ${window.from} AND ts < ${window.to}
			ORDER BY ts ASC, id ASC LIMIT ${TIMELINE_REQUESTS_MAX}
		`),
		db.all<TimelineErrorRow>(sql`
			SELECT id, ts, source, message, fingerprint
			FROM turret_session_errors
			WHERE session_id = ${sessionId}
				AND ts >= ${window.from} AND ts < ${window.to}
			ORDER BY ts ASC, id ASC LIMIT ${TIMELINE_ERRORS_MAX}
		`),
		db.all<TimelineReportRow>(sql`
			SELECT id, ts, kind, message
			FROM turret_user_feedback
			WHERE session_id = ${sessionId}
				AND ts >= ${window.from} AND ts < ${window.to}
			ORDER BY ts ASC, id ASC LIMIT ${TIMELINE_REPORTS_MAX}
		`),
	]);
	return { requests, errors, sessionReports };
}

function buildTimeline(args: {
	requests: Array<TimelineRequestRow>;
	errors: Array<TimelineErrorRow>;
	sessionReports: Array<TimelineReportRow>;
	fingerprint: string;
	requestId: string | undefined;
	focusId: string | null;
	focusTs: number | null;
}): TurretInvestigationExport["timeline"] {
	const {
		requests,
		errors,
		sessionReports,
		fingerprint,
		requestId,
		focusId,
		focusTs,
	} = args;
	return [
		...requests.map((r) => ({
			ts: r.ts,
			kind: "request" as const,
			summary: `${r.method} ${r.path} → ${r.status} in ${r.durationMs}ms${
				r.d1QueriesCount > 0
					? `, ${r.d1QueriesCount} D1 queries (${r.d1QueriesTimeMs}ms)`
					: ""
			}`,
			focus: r.id === requestId,
		})),
		...errors.map((e) => ({
			ts: e.ts,
			kind: "error" as const,
			summary: `${e.source}: ${clip(e.message ?? "(no message)", TIMELINE_TEXT_MAX)}${
				e.fingerprint === fingerprint ? " [this issue]" : ""
			}`,
			focus: e.id === focusId,
		})),
		...sessionReports.map((r) => ({
			ts: r.ts,
			kind: "report" as const,
			summary: `${r.kind} report (user-provided): ${clip(r.message, TIMELINE_TEXT_MAX)}`,
			focus: r.id === focusId,
		})),
	]
		.sort((a, b) => a.ts - b.ts)
		.map((entry) => ({ ...entry, offsetMs: entry.ts - (focusTs ?? 0) }));
}

function buildNotCapturedReasons(args: {
	focus: ExportFocus;
	replayAvailable: boolean;
	request: OccurrenceContext["request"];
	requestCount: number;
}): Array<string> {
	const { focus, replayAvailable, request, requestCount } = args;
	const reasons = [
		"Browser console output and the visual replay are not included; open the replay to see them.",
	];
	if (focus === null) {
		reasons.push(
			"The issue has no retained occurrence or report to focus on."
		);
	} else if (!replayAvailable) {
		reasons.push("The focused evidence has no playable replay.");
	}
	if (focus?.kind === "error") {
		const { correlation, stack } = focus.context.occurrence;
		if (correlation.requestId && !request) {
			reasons.push(
				"No request breadcrumb matched the occurrence's request ID."
			);
		}
		if (correlation.requestId || correlation.rayId) {
			reasons.push(
				"Cloudflare traces are sampled, so this request may have none; search Workers traces by request ID or Ray ID."
			);
		}
		if (stack) {
			reasons.push(
				"Stacks are runtime stacks; source maps were not applied."
			);
		}
	}
	if (requestCount >= TIMELINE_REQUESTS_MAX) {
		reasons.push(
			`The timeline shows the first ${TIMELINE_REQUESTS_MAX} requests in its window.`
		);
	}
	return reasons;
}

function formatExportFocus(
	focus: ExportFocus,
	request: OccurrenceContext["request"]
): TurretInvestigationExport["focus"] {
	if (focus === null) {
		return null;
	}
	if (focus.kind === "report") {
		return {
			kind: "report",
			id: focus.report.id,
			ts: focus.report.ts,
			reportKind: focus.report.kind,
			message: clip(focus.report.message, REPORT_TEXT_MAX),
			page: focus.report.url,
		};
	}
	const { occurrence, requestSpans } = focus.context;
	return {
		kind: "error",
		id: occurrence.id,
		ts: occurrence.ts,
		source: occurrence.source,
		message: occurrence.message,
		stack: occurrence.stack,
		requestId: occurrence.correlation.requestId,
		rayId: occurrence.correlation.rayId,
		deployment: occurrence.correlation.workerVersion,
		route: occurrence.correlation.route,
		httpStatus: occurrence.correlation.status,
		request: request
			? {
					method: request.method,
					path: request.path,
					status: request.status,
					durationMs: request.durationMs,
					requestId: request.requestId,
					rayId: request.rayId,
					database: {
						queries: request.d1QueriesCount,
						timeMs: request.d1QueriesTimeMs,
						rowsRead: request.d1RowsRead,
						rowsWritten: request.d1RowsWritten,
						errors: request.d1ErrorsCount,
					},
					spans: requestSpans.map((s) => ({
						kind: s.kind,
						durationMs: s.durationMs,
						statement: s.sqlShape,
						error: s.errorMessage,
					})),
				}
			: null,
	};
}

function parseNoteBody(detailJson: string): string {
	const parsed = noteDetailSchema.safeParse(JSON.parse(detailJson));
	return parsed.success ? parsed.data.body : "";
}

// Assembles the export around one focus: an occurrence, a linked report, or
// nothing when the issue has neither.
export async function buildInvestigationExport(input: {
	db: TurretDb;
	appUrl: string;
	issue: IssueDetail;
	focus: ExportFocus;
	now: number;
}): Promise<TurretInvestigationExport> {
	const { db, issue, focus, now } = input;
	const fingerprint = issue.fingerprint;
	const adminUrl = (path: string, search: Record<string, string>) => {
		const url = new URL(`/app/ts_admin/turret/${path}`, input.appUrl);
		for (const [key, value] of Object.entries(search)) {
			url.searchParams.set(key, value);
		}
		return url.toString();
	};

	const {
		focusTs,
		sessionId,
		replayAvailable,
		focusSearch,
		focusId,
		request,
	} = extractFocusMetadata(focus);
	const replayStart =
		focusTs === null ? null : Math.max(0, focusTs - TURRET_REPLAY_LEAD_MS);
	const window =
		focusTs === null
			? null
			: {
					from: focusTs - TURRET_NEARBY_BEFORE_MS,
					to: focusTs + TURRET_NEARBY_AFTER_MS,
				};

	const [timelineRows, reports, notes, recovery] = await Promise.all([
		loadSessionTimelineRows(db, sessionId, window),
		db.all<{ ts: number; kind: string; message: string }>(sql`
			SELECT fb.ts, fb.kind, fb.message
			FROM turret_issue_feedback l
			JOIN turret_user_feedback fb ON fb.id = l.feedback_id
			WHERE l.fingerprint = ${fingerprint}
			ORDER BY fb.ts DESC, fb.id DESC LIMIT ${REPORTS_MAX}
		`),
		db.all<{ createdAt: number; detailJson: string }>(sql`
			SELECT created_at AS createdAt, detail_json AS detailJson
			FROM turret_issue_activity
			WHERE fingerprint = ${fingerprint} AND kind = 'note'
			ORDER BY created_at ASC, rowid ASC LIMIT ${NOTES_MAX}
		`),
		readRecovery(db, fingerprint, now),
	]);

	const timeline = buildTimeline({
		...timelineRows,
		fingerprint,
		requestId: request?.id,
		focusId,
		focusTs,
	});
	const notCaptured = buildNotCapturedReasons({
		focus,
		replayAvailable,
		request,
		requestCount: timelineRows.requests.length,
	});

	return {
		version: 1,
		generatedAt: now,
		issue: {
			fingerprint,
			title: issue.title,
			url: adminUrl(
				`issues/${encodeURIComponent(fingerprint)}`,
				focusSearch
			),
			status: issue.status,
			priority: issue.priority,
			resolvedAt: issue.resolvedAt,
			resolvedInDeployment: issue.resolvedInVersionId,
			regressedAt: issue.regressedAt,
			firstSeenAt: issue.firstSeenAt,
			lastSeenAt: issue.lastSeenAt,
			occurrences: issue.occurrencesTotal,
			reports: issue.reportsTotal,
			replaySessions: issue.sessionsAffectedTotal,
			users: issue.usersAffectedTotal,
			deployments: issue.deployments.map((d) => ({
				deployment: d.deploymentId,
				occurrences: d.occurrences,
				firstSeenAt: d.firstSeenAt,
				lastSeenAt: d.lastSeenAt,
			})),
		},
		focus: formatExportFocus(focus, request),
		replay: {
			available: replayAvailable,
			url:
				replayAvailable && sessionId && replayStart !== null
					? adminUrl(
							`replay-sessions/${encodeURIComponent(sessionId)}`,
							{
								t: String(replayStart),
							}
						)
					: null,
		},
		timeline,
		reports: reports.map((r) => ({
			ts: r.ts,
			kind: r.kind,
			message: clip(r.message, REPORT_TEXT_MAX),
		})),
		notes: notes.map((n) => ({
			createdAt: n.createdAt,
			body: parseNoteBody(n.detailJson),
		})),
		links: issue.links.map((link) => link.url),
		recovery: recovery
			? {
					verdict: recovery.verdict,
					sessionsBefore: recovery.before.sessions,
					affectedBefore: recovery.before.affected,
					sessionsAfter: recovery.after.sessions,
					affectedAfter: recovery.after.affected,
				}
			: null,
		notCaptured,
	};
}
