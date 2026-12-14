import type { z } from "@hono/zod-openapi";
import { sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { makeCoreDb } from "../../../../bindings/d1/core/db";
import { literalContains } from "../../../../bindings/d1/literal-search";
import { makeTurretDb } from "../../../../bindings/d1/turret/db";
import {
	TURRET_ESCALATION_FACTOR,
	TURRET_ESCALATION_MIN_OCCURRENCES,
	turretIssuePrioritySchema,
} from "../../../../contracts/turret";
import type {
	turretIssueSortSchema,
	turretIssueViewSchema,
} from "../../../../contracts/turret";
import { isAdminRole } from "../../../../features/auth/policy";
import type { Bindings } from "../../../index";
import { issueHasEvidence } from "../../../turret/issues";
import { playableReplay } from "../../../turret/retention";
import {
	IssueDetailSchema,
	IssueSampleSchema,
	IssueStatusSchema,
} from "./turret-issues-schemas";

export { readOccurrenceContext } from "./turret-issue-occurrence";
export {
	IssueDetailResponseSchema,
	IssueOccurrenceResponseSchema,
	IssueSampleSchema,
	IssueStatusSchema,
	issueResolutionFields,
} from "./turret-issues-schemas";

const ISSUE_DEPLOYMENTS_MAX = 20;

export async function isAdministrator(env: Bindings, userId: string) {
	const user = await makeCoreDb(env.CORE_DB).query.auth_user.findFirst({
		where: (t, ops) => ops.eq(t.id, userId),
		columns: { role: true },
	});
	return isAdminRole(user?.role);
}

export async function issueExists(env: Bindings, fingerprint: string) {
	const row = await makeTurretDb(env.TURRET_DB).get<
		{ ok: number } | undefined
	>(sql`SELECT ${issueHasEvidence(fingerprint)} AS ok`);
	return Boolean(row?.ok);
}

export function currentDeploymentId(env: Bindings) {
	return env.CF_VERSION_METADATA?.id || null;
}

// All sample fields come from one row. ID breaks timestamp ties consistently.
const latestIssueErrorOrder = "e2.ts DESC, e2.id DESC";
const issueSampleColumns = `
	sample.id AS sampleErrorId,
	sample.session_id AS sampleSessionId,
	sample.source AS sampleSource,
	sample.message AS sampleMessage,
	sample.ts AS sampleTs
`;

type IssueSampleRow = {
	sampleErrorId: string | null;
	sampleSessionId: string | null;
	sampleSource: string | null;
	sampleMessage: string | null;
	sampleTs: number | null;
};

type IssueDetailRow = IssueSampleRow & {
	fingerprint: string;
	firstSeenAt: number;
	lastSeenAt: number;
	occurrencesTotal: number;
	reportsTotal: number;
	sessionsAffectedTotal: number;
	usersAffectedTotal: number;
	status: string;
	title: string | null;
	resolvedAt: number | null;
	regressedAt: number | null;
	resolvedInVersionId: string | null;
	priority: string;
	assigneeId: string | null;
	representativeErrorId: string | null;
};

type IssueDeploymentRow = {
	deploymentId: string | null;
	occurrences: number;
	firstSeenAt: number;
	lastSeenAt: number;
};

type IssueLinkRow = {
	id: string;
	url: string;
	createdBy: string;
	createdAt: number;
};

type IssueListRow = IssueSampleRow & {
	fingerprint: string;
	status: string | null;
	title: string | null;
	firstSeenAt: number | null;
	lastSeenAt: number | null;
	occurrences: number | null;
	reports: number | null;
	previousOccurrences: number | null;
	sessionsAffected: number | null;
	usersAffected: number | null;
	priority: string;
	assigneeId: string | null;
	resolvedAt: number | null;
	regressedAt: number | null;
	resolvedInVersionId: string | null;
};

function issueSample(row: IssueSampleRow) {
	return IssueSampleSchema.parse({
		errorId: row.sampleErrorId,
		sessionId: row.sampleSessionId,
		source: row.sampleSource,
		message: row.sampleMessage,
		ts: row.sampleTs,
	});
}

export async function readIssue(
	db: D1Database,
	fingerprint: string,
	now: number
) {
	const turretDb = makeTurretDb(db);
	const [rows, deployments, links] = await Promise.all([
		turretDb.all<IssueDetailRow>(sql`
		WITH evidence AS (
			SELECT e.ts AS ts, e.session_id AS sessionId, ses.user_id AS userId,
				1 AS isError
			FROM turret_session_errors e
			LEFT JOIN turret_sessions ses ON ses.session_id = e.session_id
			WHERE e.fingerprint = ${fingerprint}
			UNION ALL
			SELECT fb.ts, fb.session_id, fb.user_id, 0
			FROM turret_issue_feedback l
			JOIN turret_user_feedback fb ON fb.id = l.feedback_id
			WHERE l.fingerprint = ${fingerprint}
		),
		totals AS (
			SELECT ${fingerprint} AS fingerprint,
				MIN(ts) AS firstSeenAt, MAX(ts) AS lastSeenAt,
				SUM(isError) AS occurrencesTotal,
				COUNT(*) - SUM(isError) AS reportsTotal,
				COUNT(DISTINCT sessionId) AS sessionsAffectedTotal,
				COUNT(DISTINCT userId) AS usersAffectedTotal
			FROM evidence
			HAVING COUNT(*) > 0
		)
		SELECT totals.*, COALESCE(state.status, 'open') AS status,
			COALESCE(state.title, sample.message) AS title,
			state.resolved_at AS resolvedAt,
			state.regressed_at AS regressedAt,
			state.resolved_in_version_id AS resolvedInVersionId,
			COALESCE(state.priority, 'medium') AS priority,
			state.assignee_id AS assigneeId,
			COALESCE((
				SELECT e2.id FROM turret_session_errors e2
				WHERE e2.fingerprint = totals.fingerprint
					AND ${playableReplay("e2.session_id", now)}
				ORDER BY ${sql.raw(latestIssueErrorOrder)} LIMIT 1
			), sample.id) AS representativeErrorId,
			${sql.raw(issueSampleColumns)}
		FROM totals
		LEFT JOIN turret_issue_state state ON state.fingerprint = totals.fingerprint
		LEFT JOIN turret_session_errors sample ON sample.id = (
			SELECT e2.id FROM turret_session_errors e2
			WHERE e2.fingerprint = totals.fingerprint
			ORDER BY ${sql.raw(latestIssueErrorOrder)} LIMIT 1
		)
	`),
		turretDb.all<IssueDeploymentRow>(sql`
		SELECT deployment_id AS deploymentId, COUNT(*) AS occurrences,
			MIN(ts) AS firstSeenAt, MAX(ts) AS lastSeenAt
		FROM turret_session_errors WHERE fingerprint = ${fingerprint}
		GROUP BY deployment_id
		ORDER BY lastSeenAt DESC
		LIMIT ${ISSUE_DEPLOYMENTS_MAX}
	`),
		turretDb.all<IssueLinkRow>(sql`
		SELECT id, url, created_by AS createdBy, created_at AS createdAt
		FROM turret_issue_links WHERE fingerprint = ${fingerprint}
		ORDER BY created_at ASC, rowid ASC
	`),
	]);
	const row = rows[0];
	return row
		? IssueDetailSchema.parse({
				...row,
				sample: issueSample(row),
				deployments,
				links,
			})
		: null;
}

function buildAssigneeFilter(
	assignee: string | undefined,
	adminId: string
): SQL {
	if (assignee === undefined) {
		return sql``;
	}
	if (assignee === "none") {
		return sql`AND f.assigneeId IS NULL`;
	}
	const targetAssignee = assignee === "me" ? adminId : assignee;
	return sql`AND f.assigneeId = ${targetAssignee}`;
}

export async function listTurretIssues(input: {
	db: D1Database;
	adminId: string;
	view: z.infer<typeof turretIssueViewSchema>;
	sort: z.infer<typeof turretIssueSortSchema>;
	assignee: string | undefined;
	q: string;
	fromMs: number;
	toMs: number;
	limit: number;
	offset: number;
}) {
	const {
		db,
		adminId,
		view,
		sort,
		assignee,
		q,
		fromMs,
		toMs,
		limit,
		offset,
	} = input;
	const status = view === "resolved" || view === "ignored" ? view : "open";
	const previousFromMs = fromMs - (toMs - fromMs);
	const viewFilter = {
		open: sql``,
		resolved: sql``,
		ignored: sql``,
		new: sql`AND f.firstSeenAt >= ${fromMs}`,
		escalating: sql`AND f.occurrences >= ${TURRET_ESCALATION_MIN_OCCURRENCES}
			AND f.occurrences >= ${TURRET_ESCALATION_FACTOR} * f.previousOccurrences`,
		regressed: sql`AND f.regressedAt IS NOT NULL`,
	}[view];
	const order = {
		lastSeen: sql`f.lastSeenAt DESC`,
		users: sql`f.usersAffected DESC, f.occurrences DESC, f.lastSeenAt DESC`,
		occurrences: sql`f.occurrences DESC, f.lastSeenAt DESC`,
		priority: sql`CASE f.priority WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END, f.lastSeenAt DESC`,
	}[sort];
	const assigneeFilter = buildAssigneeFilter(assignee, adminId);

	const sqlText = sql`
		WITH evidence AS (
			SELECT e.fingerprint AS fingerprint, e.ts AS ts,
				e.session_id AS sessionId, ses.user_id AS userId, 1 AS isError
			FROM turret_session_errors e
			LEFT JOIN turret_sessions ses ON ses.session_id = e.session_id
			WHERE e.fingerprint IS NOT NULL
				AND e.ts >= ${fromMs} AND e.ts < ${toMs}
			UNION ALL
			SELECT l.fingerprint, fb.ts, fb.session_id, fb.user_id, 0
			FROM turret_issue_feedback l
			JOIN turret_user_feedback fb ON fb.id = l.feedback_id
			WHERE fb.ts >= ${fromMs} AND fb.ts < ${toMs}
		),
		base AS (
			SELECT
				fingerprint,
				MAX(ts) AS lastSeenAt,
				SUM(isError) AS occurrences,
				COUNT(*) - SUM(isError) AS reports,
				COUNT(DISTINCT sessionId) AS sessionsAffected,
				COUNT(DISTINCT userId) AS usersAffected
			FROM evidence
			GROUP BY fingerprint
		),
		filtered AS (
			SELECT
				b.fingerprint,
				-- First seen across retained evidence, not just this window.
				(
					SELECT MIN(ts) FROM (
						SELECT e4.ts FROM turret_session_errors e4
						WHERE e4.fingerprint = b.fingerprint
						UNION ALL
						SELECT fb4.ts FROM turret_issue_feedback l4
						JOIN turret_user_feedback fb4 ON fb4.id = l4.feedback_id
						WHERE l4.fingerprint = b.fingerprint
					)
				) AS firstSeenAt,
				b.lastSeenAt,
				b.occurrences,
				b.reports,
				(
					SELECT COUNT(*) FROM turret_session_errors e5
					WHERE e5.fingerprint = b.fingerprint
						AND e5.ts >= ${previousFromMs} AND e5.ts < ${fromMs}
				) AS previousOccurrences,
				b.sessionsAffected,
				b.usersAffected,
				COALESCE(s.status, 'open') AS status,
				COALESCE(s.priority, 'medium') AS priority,
				s.assignee_id AS assigneeId,
				s.title AS stateTitle,
				s.resolved_at AS resolvedAt,
				s.regressed_at AS regressedAt,
				s.resolved_in_version_id AS resolvedInVersionId
			FROM base b
			LEFT JOIN turret_issue_state s ON s.fingerprint = b.fingerprint
			WHERE COALESCE(s.status, 'open') = ${status}
				AND (
					${q} = ''
					OR ${literalContains(sql`COALESCE(s.title, '')`, q)}
					OR EXISTS (
						SELECT 1
						FROM turret_session_errors e3
						WHERE e3.fingerprint = b.fingerprint
							AND e3.ts >= ${fromMs} AND e3.ts < ${toMs}
							AND (
								${literalContains(sql`COALESCE(e3.message, '')`, q)}
								OR ${literalContains(sql`COALESCE(e3.stack, '')`, q)}
							)
						LIMIT 1
					)
					OR EXISTS (
						SELECT 1
						FROM turret_issue_feedback l3
						JOIN turret_user_feedback fb3 ON fb3.id = l3.feedback_id
						WHERE l3.fingerprint = b.fingerprint
							AND fb3.ts >= ${fromMs} AND fb3.ts < ${toMs}
							AND ${literalContains(sql`fb3.message`, q)}
						LIMIT 1
					)
				)
		)
		SELECT
			f.fingerprint AS fingerprint,
			f.status AS status,
			COALESCE(f.stateTitle, sample.message) AS title,
			f.firstSeenAt AS firstSeenAt,
			f.lastSeenAt AS lastSeenAt,
			f.occurrences AS occurrences,
			f.reports AS reports,
			f.previousOccurrences AS previousOccurrences,
			f.sessionsAffected AS sessionsAffected,
			f.usersAffected AS usersAffected,
			f.priority AS priority,
			f.assigneeId AS assigneeId,
			f.resolvedAt AS resolvedAt,
			f.regressedAt AS regressedAt,
			f.resolvedInVersionId AS resolvedInVersionId,
			${sql.raw(issueSampleColumns)}
		FROM filtered f
		LEFT JOIN turret_session_errors sample ON sample.id = (
			SELECT e2.id FROM turret_session_errors e2
			WHERE e2.fingerprint = f.fingerprint AND e2.ts >= ${fromMs} AND e2.ts < ${toMs}
			ORDER BY ${sql.raw(latestIssueErrorOrder)} LIMIT 1
		)
		WHERE 1 = 1 ${viewFilter} ${assigneeFilter}
		ORDER BY ${order}, f.fingerprint DESC
		LIMIT ${limit} OFFSET ${offset};
	`;

	const rows = await makeTurretDb(db).all<IssueListRow>(sqlText);

	return rows.map((r) => ({
		fingerprint: String(r.fingerprint),
		status: IssueStatusSchema.parse(r.status ?? "open"),
		title:
			r.title !== null && r.title !== undefined ? String(r.title) : null,
		firstSeenAt: Number(r.firstSeenAt ?? 0),
		lastSeenAt: Number(r.lastSeenAt ?? 0),
		occurrences: Number(r.occurrences ?? 0),
		reports: Number(r.reports ?? 0),
		previousOccurrences: Number(r.previousOccurrences ?? 0),
		sessionsAffected: Number(r.sessionsAffected ?? 0),
		usersAffected: Number(r.usersAffected ?? 0),
		priority: turretIssuePrioritySchema.parse(r.priority),
		assigneeId:
			r.assigneeId !== null && r.assigneeId !== undefined
				? String(r.assigneeId)
				: null,
		resolvedAt:
			r.resolvedAt !== null && r.resolvedAt !== undefined
				? Number(r.resolvedAt)
				: null,
		regressedAt:
			r.regressedAt !== null && r.regressedAt !== undefined
				? Number(r.regressedAt)
				: null,
		resolvedInVersionId:
			r.resolvedInVersionId !== null &&
			r.resolvedInVersionId !== undefined
				? String(r.resolvedInVersionId)
				: null,
		sample: issueSample(r),
	}));
}
