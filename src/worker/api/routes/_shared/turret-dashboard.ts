import { and, countDistinct, gte, lt } from "drizzle-orm";
import { makeTurretDb } from "../../../../bindings/d1/turret/db";
import { turretSessions } from "../../../../bindings/d1/turret/schema";
import { DAY_MS } from "../../../../lib/time";
import type { Bindings } from "../../../index";
import { retainedReplay } from "../../../turret/retention";
import { startOfUtcWeekMs } from "./time";

const WEEK_MS = 7 * DAY_MS;

export type WeeklyPoint = { weekStartMs: number; value: number };

export function pctDelta(current: number, previous: number): number | null {
	if (!Number.isFinite(current) || !Number.isFinite(previous)) {
		return null;
	}
	if (previous === 0) {
		return null;
	}
	return ((current - previous) / previous) * 100;
}

async function loadWeeklyUserSeries(
	coreDb: D1Database,
	currentWeekStart: number,
	totalUsersNow: number
) {
	// 8 completed weeks ending at currentWeekStart (start of this week).
	const weekEnds: Array<number> = [];
	for (let i = 8; i >= 0; i--) {
		weekEnds.push(currentWeekStart - i * WEEK_MS);
	}
	const totalsBeforeEndStmt =
		"SELECT COUNT(*) AS c FROM auth_user WHERE created_at < ?";
	const totalsBeforeResults = await coreDb.batch<{ c: number }>(
		weekEnds.map((end) => coreDb.prepare(totalsBeforeEndStmt).bind(end))
	);
	const totalsBefore = totalsBeforeResults.map((r) =>
		Number(r.results?.[0]?.c ?? 0)
	);
	const totalUsersPrevWeek = totalsBefore.at(-1) ?? 0;
	const totalUsersDeltaPct = pctDelta(totalUsersNow, totalUsersPrevWeek);

	const seriesTotalUsersWeekly: Array<WeeklyPoint> = [];
	const seriesNewUsersWeekly: Array<WeeklyPoint> = [];
	for (let index = 1; index < weekEnds.length; index += 1) {
		const end = weekEnds[index];
		const total = totalsBefore[index];
		const previous = totalsBefore[index - 1];
		if (
			end === undefined ||
			total === undefined ||
			previous === undefined
		) {
			throw new Error("Invariant violated: one total per week end.");
		}
		const weekStartMs = end - WEEK_MS;
		seriesTotalUsersWeekly.push({ weekStartMs, value: total });
		seriesNewUsersWeekly.push({
			weekStartMs,
			value: total - previous,
		});
	}
	const newUsersDeltaPctWoW = pctDelta(
		seriesNewUsersWeekly.at(-1)?.value ?? 0,
		seriesNewUsersWeekly.at(-2)?.value ?? 0
	);
	return {
		totalUsersPrevWeek,
		totalUsersDeltaPct,
		seriesTotalUsersWeekly,
		seriesNewUsersWeekly,
		newUsersDeltaPctWoW,
	};
}

async function loadWeeklyRetentionSeries(
	coreDb: D1Database,
	turretDb: D1Database,
	currentWeekStart: number
) {
	// New-user retention: signups in week W who are active in week W+1.
	// We expose 8 stable cohort weeks: (currentWeekStart - 9w) .. (currentWeekStart - 2w)
	const cohortStarts: Array<number> = [];
	for (let i = 9; i >= 2; i--) {
		cohortStarts.push(currentWeekStart - i * WEEK_MS);
	}

	const cohortCounts = await coreDb.batch<{ c: number }>(
		cohortStarts.map((start) =>
			coreDb
				.prepare(
					"SELECT COUNT(*) AS c FROM auth_user WHERE created_at >= ? AND created_at < ?"
				)
				.bind(start, start + WEEK_MS)
		)
	);
	const cohortSizes = cohortCounts.map((r) => Number(r.results?.[0]?.c ?? 0));

	const retainedCounts = await turretDb.batch<{ c: number }>(
		cohortStarts.map((start) =>
			turretDb
				.prepare(
					"SELECT COUNT(DISTINCT p.user_id) AS c FROM turret_user_profile p JOIN turret_user_activity_weekly a ON a.user_id = p.user_id AND a.week_start_ms = ? WHERE p.signed_up_week_start_ms = ?"
				)
				.bind(start + WEEK_MS, start)
		)
	);
	const retained = retainedCounts.map((r) => Number(r.results?.[0]?.c ?? 0));

	const seriesNewUserRetentionWeeklyPct = cohortStarts.map((start, idx) => {
		const denom = cohortSizes[idx] ?? 0;
		const num = retained[idx] ?? 0;
		const value = denom === 0 ? null : (num / denom) * 100;
		return { weekStartMs: start, value };
	});
	const lastRetention = seriesNewUserRetentionWeeklyPct.at(-1)?.value;
	const prevRetention = seriesNewUserRetentionWeeklyPct.at(-2)?.value;
	const retentionDeltaPctWoW =
		lastRetention === null ||
		lastRetention === undefined ||
		prevRetention === null ||
		prevRetention === undefined
			? null
			: pctDelta(lastRetention, prevRetention);

	return {
		seriesNewUserRetentionWeeklyPct,
		retentionDeltaPctWoW,
	};
}

export async function loadTurretDashboardStats(env: Bindings, nowMs: number) {
	const currentWeekStart = startOfUtcWeekMs(nowMs);

	const totalUsersNowRow = await env.CORE_DB.prepare(
		"SELECT COUNT(*) AS c FROM auth_user"
	).first<{ c: number }>();
	const totalUsersNow = Number(totalUsersNowRow?.c ?? 0);

	const newUsers24hRow = await env.CORE_DB.prepare(
		"SELECT COUNT(*) AS c FROM auth_user WHERE created_at >= ? AND created_at < ?"
	)
		.bind(nowMs - DAY_MS, nowMs)
		.first<{ c: number }>();
	const newUsers24h = Number(newUsers24hRow?.c ?? 0);

	// This measures available replay evidence, not complete user activity.
	const [replayUsers] = await makeTurretDb(env.TURRET_DB)
		.select({ count: countDistinct(turretSessions.userId) })
		.from(turretSessions)
		.where(
			and(
				retainedReplay(),
				gte(turretSessions.startedAt, new Date(nowMs - DAY_MS)),
				lt(turretSessions.startedAt, new Date(nowMs))
			)
		);
	// An aggregate without GROUP BY always returns exactly one row.
	if (replayUsers === undefined) {
		throw new Error("Invariant violated: an aggregate returns a row.");
	}
	const usersWithRetainedReplays24h = replayUsers.count;

	const weeklyUsers = await loadWeeklyUserSeries(
		env.CORE_DB,
		currentWeekStart,
		totalUsersNow
	);
	const weeklyRetention = await loadWeeklyRetentionSeries(
		env.CORE_DB,
		env.TURRET_DB,
		currentWeekStart
	);

	return {
		usersWithRetainedReplays24h,
		newUsers24h,
		totalUsersNow,
		...weeklyUsers,
		...weeklyRetention,
	};
}
