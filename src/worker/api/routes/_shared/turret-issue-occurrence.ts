import { z } from "@hono/zod-openapi";
import { sql } from "drizzle-orm";
import { makeTurretDb } from "../../../../bindings/d1/turret/db";
import { playableReplay } from "../../../turret/retention";
import {
	IssueOccurrenceCorrelationSchema,
	IssueOccurrenceRowSchema,
} from "./turret-issues-schemas";

type IssueOccurrenceQueryRow = {
	id: string;
	sessionId: string | null;
	ts: number;
	source: string;
	message: string | null;
	stack: string | null;
	extraJson: string | null;
	replayAvailable: number | boolean;
	newerId: string | null;
	olderId: string | null;
};

// Worker capture writes these keys; client errors carry arbitrary extras, so
// each field is read independently and missing or mistyped keys become null.
const capturedString = z.string().nullable().catch(null).default(null);
const capturedExtraSchema = z
	.object({
		request_id: capturedString,
		ray_id: capturedString,
		worker_version: capturedString,
		method: capturedString,
		path: capturedString,
		status: z.number().nullable().catch(null).default(null),
	})
	.catch({
		request_id: null,
		ray_id: null,
		worker_version: null,
		method: null,
		path: null,
		status: null,
	});

function parseCapturedExtra(
	extraJson: string | null
): z.infer<typeof capturedExtraSchema> {
	if (!extraJson) {
		return capturedExtraSchema.parse(null);
	}
	try {
		return capturedExtraSchema.parse(JSON.parse(extraJson));
	} catch {
		return capturedExtraSchema.parse(null);
	}
}

function occurrenceCorrelation(extraJson: string | null) {
	const extra = parseCapturedExtra(extraJson);
	return IssueOccurrenceCorrelationSchema.parse({
		requestId: extra.request_id,
		rayId: extra.ray_id,
		workerVersion: extra.worker_version,
		method: extra.method,
		route: extra.path,
		status: extra.status,
	});
}

// One occurrence with its correlation and the request it failed in.
export async function readOccurrenceContext(
	d1: D1Database,
	fingerprint: string,
	errorId: string,
	now: number
) {
	// Neighbors follow the occurrence order used by the events list.
	const db = makeTurretDb(d1);
	const row = await db.get<IssueOccurrenceQueryRow | undefined>(sql`
		SELECT
			e.id, e.session_id AS sessionId, e.ts, e.source, e.message,
			e.stack, e.extra_json AS extraJson,
			${playableReplay("e.session_id", now)} AS replayAvailable,
			(
				SELECT n.id FROM turret_session_errors n
				WHERE n.fingerprint = e.fingerprint
					AND (n.ts > e.ts OR (n.ts = e.ts AND n.id > e.id))
				ORDER BY n.ts ASC, n.id ASC LIMIT 1
			) AS newerId,
			(
				SELECT o.id FROM turret_session_errors o
				WHERE o.fingerprint = e.fingerprint
					AND (o.ts < e.ts OR (o.ts = e.ts AND o.id < e.id))
				ORDER BY o.ts DESC, o.id DESC LIMIT 1
			) AS olderId
		FROM turret_session_errors e
		WHERE e.id = ${errorId} AND e.fingerprint = ${fingerprint}
	`);
	if (!row) {
		return null;
	}

	const occurrence = IssueOccurrenceRowSchema.parse(row);
	const correlation = occurrenceCorrelation(occurrence.extraJson);

	// Caller-supplied request IDs can repeat, so prefer the observation
	// from the same replay session that is closest in time.
	const request = correlation.requestId
		? ((await db.query.turretRequestBreadcrumbs.findFirst({
				where: (t, ops) =>
					ops.eq(t.requestId, correlation.requestId ?? ""),
				orderBy: (t) => [
					sql`${t.sessionId} IS ${occurrence.sessionId} DESC`,
					sql`ABS(${t.ts} - ${occurrence.ts}) ASC`,
				],
			})) ?? null)
		: null;
	const requestSpans = request
		? await db.query.turretRequestSpans.findMany({
				where: (t, ops) => ops.eq(t.breadcrumbId, request.id),
				orderBy: (t, ops) => [ops.asc(t.ts), ops.asc(t.id)],
			})
		: [];

	return {
		occurrence: {
			...occurrence,
			replayAvailable: Boolean(occurrence.replayAvailable),
			correlation,
		},
		request,
		requestSpans,
	};
}
