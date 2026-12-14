import type { TurretIssuePatch } from "../../contracts/turret";
import { createFSM } from "xstate/fsm";
import { and, eq, inArray, isNull, lt, ne, or, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { batchSql } from "../../bindings/d1/sql-batch";
import type { TurretDb } from "../../bindings/d1/turret/db";
import { turretIssueStatusSchema } from "../../contracts/turret";
import type {
	TurretIssueActivityKind,
	TurretIssueStatus,
} from "../../contracts/turret";
import {
	turretIssueFeedback,
	turretIssueState,
	turretSessionErrors,
	turretSessions,
	turretUserFeedback,
} from "../../bindings/d1/turret/schema";

export type IssueEvent =
	| { type: "reopen" }
	| { type: "ignore" }
	| { type: "resolve" }
	| { type: "regression" };

export const issueLifecycle = createFSM<
	Record<string, never>,
	IssueEvent,
	Record<TurretIssueStatus, never>
>({
	initial: "open",
	states: {
		open: {
			on: {
				reopen: { target: "open" },
				ignore: { target: "ignored" },
				resolve: { target: "resolved" },
			},
		},
		ignored: {
			on: {
				reopen: { target: "open" },
				ignore: { target: "ignored" },
				resolve: { target: "resolved" },
			},
		},
		resolved: {
			on: {
				reopen: { target: "open" },
				ignore: { target: "ignored" },
				resolve: { target: "resolved" },
				regression: { target: "open" },
			},
		},
	},
});

const statusEventMap: Record<
	TurretIssueStatus,
	Exclude<IssueEvent["type"], "regression">
> = {
	open: "reopen",
	ignored: "ignore",
	resolved: "resolve",
};

export function issueEventForStatus(status: TurretIssueStatus): IssueEvent {
	return { type: statusEventMap[status] };
}

function afterEvent(status: TurretIssueStatus, event: IssueEvent) {
	return issueLifecycle.transition(
		{ ...issueLifecycle.initialState, value: status },
		event
	)[0].value;
}

// Select the source states in SQL so the machine decides against the row
// being written, including when a staff update races new evidence.
export function issueSourcesFor(target: TurretIssueStatus, event: IssueEvent) {
	return turretIssueStatusSchema.options.filter(
		(state) => afterEvent(state, event) === target
	);
}
const regressionTarget = "open";
const regressionSources = issueSourcesFor(regressionTarget, {
	type: "regression",
}).filter((state) => state !== regressionTarget);

// The deployment that served a replay session, for evidence captured in it.
export function sessionDeployment(sessionId: string) {
	return sql`(SELECT ${turretSessions.workerVersionId} FROM ${turretSessions} WHERE ${turretSessions.sessionId} = ${sessionId})`;
}

// An issue exists while it has retained evidence: error occurrences with its
// fingerprint or feedback reports linked to it.
export function issueHasEvidence(fingerprint: string | SQL) {
	return sql`(
		EXISTS (SELECT 1 FROM ${turretSessionErrors} WHERE ${turretSessionErrors.fingerprint} = ${fingerprint})
		OR EXISTS (SELECT 1 FROM ${turretIssueFeedback} WHERE ${turretIssueFeedback.fingerprint} = ${fingerprint})
	)`;
}

// Evidence after an issue's resolution (an error occurrence or a linked
// report) disproves the fix, so it reopens the issue as regressed. Occurrence time, not arrival time, decides: an error
// captured before resolution but delivered afterward does not regress it.
// An issue resolved for the next deployment still expects occurrences from the
// deployment that was serving when it was resolved. An occurrence from an
// unknown deployment can't be ruled out, so it regresses the issue.
export function reopenResolvedIssue(
	db: TurretDb,
	fingerprint: string,
	ts: Date,
	deployment: SQL,
	now: number,
	// Further conditions the evidence must meet within the same statement.
	guard?: SQL
) {
	return db
		.update(turretIssueState)
		.set({
			status: regressionTarget,
			regressedAt: ts,
			updatedAt: new Date(now),
		})
		.where(
			and(
				eq(turretIssueState.fingerprint, fingerprint),
				inArray(turretIssueState.status, regressionSources),
				lt(turretIssueState.resolvedAt, ts),
				or(
					isNull(turretIssueState.resolvedInVersionId),
					sql`${deployment} IS NULL`,
					ne(turretIssueState.resolvedInVersionId, deployment)
				),
				guard
			)
		);
}

// The fingerprint of an issue promoted from a feedback report. Promoting the
// same report again addresses the same issue.
export function reportIssueFingerprint(feedbackId: string) {
	return `report:${feedbackId}`;
}

function reportIssueTitle(message: string) {
	return (message.split("\n").find((line) => line.trim()) ?? message)
		.trim()
		.slice(0, 200);
}

// Links a report to an issue, moving it from any previous issue. With
// `promote`, the report becomes the first evidence for a new issue; otherwise
// the issue must already have evidence. The link, the report's triage status,
// and any regression it causes commit together. Returns false when the report
// or target issue does not exist.
export async function linkFeedbackToIssue(
	db: TurretDb,
	input: {
		feedbackId: string;
		fingerprint: string;
		promote: boolean;
		now: number;
	}
) {
	const { feedbackId, fingerprint, now } = input;
	const report = await db.query.turretUserFeedback.findFirst({
		where: eq(turretUserFeedback.id, feedbackId),
		columns: { ts: true, sessionId: true, message: true },
	});
	if (!report) {
		return false;
	}
	const linked = sql`EXISTS (
		SELECT 1 FROM turret_issue_feedback
		WHERE feedback_id = ${feedbackId} AND fingerprint = ${fingerprint}
	)`;
	const [, link] = await batchSql(db.$client, [
		input.promote
			? sql`
				INSERT INTO turret_issue_state (fingerprint, status, title, created_at, updated_at)
				VALUES (${fingerprint}, 'open', ${reportIssueTitle(report.message)}, ${now}, ${now})
				ON CONFLICT(fingerprint) DO NOTHING
			`
			: sql`SELECT 1`,
		sql`
			INSERT INTO turret_issue_feedback (feedback_id, fingerprint, created_at)
			SELECT id, ${fingerprint}, ${now} FROM turret_user_feedback
			WHERE id = ${feedbackId}
				AND (${input.promote ? 1 : 0} OR ${issueHasEvidence(fingerprint)})
			ON CONFLICT(feedback_id) DO UPDATE SET
				fingerprint = excluded.fingerprint,
				created_at = excluded.created_at
		`,
		sql`
			UPDATE turret_user_feedback SET status = 'triaged', updated_at = ${now}
			WHERE id = ${feedbackId} AND status = 'open' AND ${linked}
		`,
		reopenResolvedIssue(
			db,
			fingerprint,
			report.ts,
			sessionDeployment(report.sessionId),
			now,
			linked
		).getSQL(),
	]);
	if (link === undefined) {
		throw new Error("Invariant violated: one result per statement.");
	}
	return link.meta.changes > 0;
}

// An activity row for an existing issue. `when` restricts recording to real
// changes, evaluated before the change in the same batch.
export function issueActivity(input: {
	fingerprint: string;
	actorId: string;
	kind: TurretIssueActivityKind;
	detail: unknown;
	now: number;
	when?: SQL;
}) {
	return sql`
		INSERT INTO turret_issue_activity (id, fingerprint, actor_id, kind, detail_json, created_at)
		SELECT ${crypto.randomUUID()}, ${input.fingerprint}, ${input.actorId}, ${input.kind},
			${JSON.stringify(input.detail)}, ${input.now}
		WHERE ${issueHasEvidence(input.fingerprint)} AND ${input.when ?? sql`1`}
	`;
}

function buildPatchActivityStatements(input: {
	fingerprint: string;
	actorId: string;
	body: TurretIssuePatch;
	status: TurretIssueStatus;
	resolvedInVersionId: string | null;
	allowed: SQL;
	stored: (column: string) => SQL;
	now: number;
}): Array<SQL> {
	const {
		fingerprint,
		actorId,
		body,
		status,
		resolvedInVersionId,
		allowed,
		stored,
		now,
	} = input;
	const statements: Array<SQL> = [];
	if (body.status !== undefined) {
		statements.push(
			issueActivity({
				fingerprint,
				actorId,
				kind: "status",
				detail:
					status === "resolved"
						? { status, resolveIn: body.resolveIn ?? "now" }
						: { status },
				now,
				when: sql`${allowed} AND (
					${status} IS NOT COALESCE(${stored("status")}, 'open')
					OR (${status} = 'resolved'
						AND ${resolvedInVersionId} IS NOT ${stored("resolved_in_version_id")})
				)`,
			})
		);
	}
	if (body.priority !== undefined) {
		statements.push(
			issueActivity({
				fingerprint,
				actorId,
				kind: "priority",
				detail: { priority: body.priority },
				now,
				when: sql`${allowed} AND ${body.priority} IS NOT COALESCE(${stored("priority")}, 'medium')`,
			})
		);
	}
	if (body.assigneeId !== undefined) {
		statements.push(
			issueActivity({
				fingerprint,
				actorId,
				kind: "assignee",
				detail: { assigneeId: body.assigneeId },
				now,
				when: sql`${allowed} AND ${body.assigneeId} IS NOT ${stored("assignee_id")}`,
			})
		);
	}
	return statements;
}

export async function patchIssue(
	db: TurretDb,
	fingerprint: string,
	body: TurretIssuePatch,
	actorId: string,
	deployment: string | null,
	now: number
) {
	const status = body.status ?? issueLifecycle.initialState.value;
	const resolvedInVersionId =
		status === "resolved" && body.resolveIn === "next_deployment"
			? deployment
			: null;
	const stored = (column: string) =>
		sql`(SELECT ${sql.raw(column)} FROM turret_issue_state WHERE fingerprint = ${fingerprint})`;
	const allowed =
		body.status === undefined
			? sql`1`
			: inArray(
					sql`COALESCE(${stored("status")}, ${issueLifecycle.initialState.value})`,
					issueSourcesFor(status, issueEventForStatus(status))
				);
	// Activity rows precede the write in one batch, so each compares its
	// new value with the stored one and records only real changes.
	const activity = buildPatchActivityStatements({
		fingerprint,
		actorId,
		body,
		status,
		resolvedInVersionId,
		allowed,
		stored,
		now,
	});
	// Existence and patch semantics belong to the write statement. Omitted
	// fields retain their current stored value, including concurrent edits.
	// A status change records when resolution began and clears any
	// regression marker; repeating the current status changes neither.
	// Resolving always sets which deployment's occurrences are expected,
	// so resolving again can switch between "now" and "next deployment".
	const setStatus = body.status !== undefined ? 1 : 0;
	const statusChanged = sql`${setStatus} AND excluded.status != turret_issue_state.status`;
	const results = await batchSql(db.$client, [
		...activity,
		sql`
				INSERT INTO turret_issue_state (fingerprint, status, title, priority, assignee_id, resolved_at, resolved_in_version_id, regressed_at, created_at, updated_at)
				SELECT ${fingerprint}, ${status}, ${body.title ?? null}, ${body.priority ?? "medium"},
					${body.assigneeId ?? null},
					${status === "resolved" ? now : null},
					${resolvedInVersionId},
					NULL, ${now}, ${now}
				WHERE ${issueHasEvidence(fingerprint)} AND ${allowed}
				ON CONFLICT(fingerprint) DO UPDATE SET
					resolved_at = CASE WHEN ${statusChanged} THEN excluded.resolved_at ELSE turret_issue_state.resolved_at END,
					resolved_in_version_id = CASE
						WHEN ${setStatus && status === "resolved" ? 1 : 0} THEN excluded.resolved_in_version_id
						WHEN ${statusChanged} THEN NULL
						ELSE turret_issue_state.resolved_in_version_id
					END,
					regressed_at = CASE WHEN ${statusChanged} THEN NULL ELSE turret_issue_state.regressed_at END,
					status = CASE WHEN ${setStatus} THEN excluded.status ELSE turret_issue_state.status END,
					title = CASE WHEN ${body.title !== undefined ? 1 : 0} THEN excluded.title ELSE turret_issue_state.title END,
					priority = CASE WHEN ${body.priority !== undefined ? 1 : 0} THEN excluded.priority ELSE turret_issue_state.priority END,
					assignee_id = CASE WHEN ${body.assigneeId !== undefined ? 1 : 0} THEN excluded.assignee_id ELSE turret_issue_state.assignee_id END,
					updated_at = excluded.updated_at
			`,
	]);
	return (results.at(-1)?.meta.changes ?? 0) > 0;
}
