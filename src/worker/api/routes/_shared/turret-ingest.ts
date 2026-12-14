import { z } from "@hono/zod-openapi";
import type { MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { makeTurretDb } from "../../../../bindings/d1/turret/db";
import { REPLAY_CHUNK_BYTES_MAX } from "../../../../contracts/turret-ingest";
import type { Bindings } from "../../../index";
import {
	normalizeTurretCompliance,
	readTurretCompliance,
} from "../../../turret/compliance";
import { resolveTurretModeStatus } from "../../../turret/mode";
import type { TurretModeStatus } from "../../../turret/mode";
import { readRetainedReplay } from "../../../turret/retention";
import { getBearerToken, requiredSameOrigin } from "./request-security";
import { startOfUtcWeekMs } from "./time";
import { verifyUploadToken } from "./turret-upload-token";
import type { UploadTokenPayload } from "./turret-upload-token";

export type TurretEnv = {
	Bindings: Bindings;
	Variables: { upload: UploadTokenPayload };
};

export const ErrorResponseSchema = z
	.object({
		error: z.string(),
		code: z.string().optional(),
	})
	.openapi("ErrorResponse");

export const OkResponseSchema = z
	.object({
		ok: z.literal(true),
	})
	.openapi("OkResponse");

export type DisabledIngestPayload = {
	error: string;
	code: string;
};

export function disabledIngestResponse(
	mode: TurretModeStatus
): DisabledIngestPayload {
	if (mode.effectiveMode === "off") {
		return {
			error: "Turret ingestion is disabled",
			code: "TURRET_DISABLED",
		};
	}

	if (mode.reason === "missing_turret_signing_key") {
		return {
			error: "Turret ingestion unavailable: missing signing key",
			code: "TURRET_DEGRADED_MISSING_SIGNING_KEY",
		};
	}

	return {
		error: "Turret ingestion is disabled in basic mode",
		code: "TURRET_BASIC_NO_INGEST",
	};
}

export async function getComplianceBundle(env: { TURRET_CFG?: KVNamespace }) {
	if (!env.TURRET_CFG) {
		return normalizeTurretCompliance({});
	}
	return readTurretCompliance({ TURRET_CFG: env.TURRET_CFG });
}

export const requireTurretOrigin: MiddlewareHandler<{
	Bindings: Bindings;
}> = async (c, next) => {
	const reason = requiredSameOrigin(c.env.APP_URL, c.req.raw);
	if (reason) {
		return c.json({ error: "Forbidden", code: reason }, 403, {
			"Cache-Control": "no-store",
		});
	}
	await next();
	return;
};

// Upload endpoints share mode and token authorization, before request-body validation.
export const requireUpload: MiddlewareHandler<TurretEnv> = async (c, next) => {
	const mode = resolveTurretModeStatus({
		modeRaw: c.env.TURRET_MODE,
		hasSigningKey: Boolean(c.env.TURRET_SIGNING_KEY),
	});
	if (!mode.ingestEnabled || !c.env.TURRET_SIGNING_KEY) {
		return c.json(disabledIngestResponse(mode), 503, {
			"Cache-Control": "no-store",
		});
	}
	const token = getBearerToken(c.req.raw);
	if (!token) {
		return c.json({ error: "Unauthorized" }, 401);
	}
	const payload = await verifyUploadToken(
		c.env.TURRET_SIGNING_KEY,
		token,
		Date.now()
	);
	if (!payload || payload.sid !== c.req.param("id")) {
		return c.json({ error: "Unauthorized" }, 401);
	}
	if (
		!(await readRetainedReplay(makeTurretDb(c.env.TURRET_DB), payload.sid))
	) {
		return c.json({ error: "Unauthorized" }, 401);
	}
	c.set("upload", payload);
	await next();
	return;
};

const chunkBodyLimit = bodyLimit({
	maxSize: REPLAY_CHUNK_BYTES_MAX,
	onError: (c) => c.json({ error: "Payload too large" }, 413),
});

export const limitReplayChunk: MiddlewareHandler<TurretEnv> = async (
	c,
	next
) => {
	// Hono's body limiter trusts Content-Length when present. Measure the stream even
	// when the header is missing or incorrect, before the JSON validator reads it.
	const headers = new Headers(c.req.raw.headers);
	// oxlint-disable-next-line drizzle/enforce-delete-with-where -- Removes request metadata, not a database row.
	headers.delete("Content-Length");
	c.req.raw = new Request(c.req.raw, { headers });
	return chunkBodyLimit(c, next);
};

// Best-effort analytics side effects:
// - cache user signup week in TURRET_DB for retention calculations
// - record weekly activity bit for this user
export async function recordUserWeeklyActivity(
	env: Pick<Bindings, "CORE_DB" | "TURRET_DB">,
	userId: string,
	now: number
): Promise<void> {
	try {
		const weekStartMs = startOfUtcWeekMs(now);
		await env.TURRET_DB.prepare(
			"INSERT OR IGNORE INTO turret_user_activity_weekly (user_id, week_start_ms, first_seen_at) VALUES (?, ?, ?)"
		)
			.bind(userId, weekStartMs, now)
			.run();

		const existingProfile = await env.TURRET_DB.prepare(
			"SELECT user_id FROM turret_user_profile WHERE user_id = ? LIMIT 1"
		)
			.bind(userId)
			.first();
		if (existingProfile) {
			return;
		}
		const row = await env.CORE_DB.prepare(
			"SELECT created_at FROM auth_user WHERE id = ? LIMIT 1"
		)
			.bind(userId)
			.first<{ created_at: number }>();
		if (row?.created_at === null || row?.created_at === undefined) {
			return;
		}
		const signedUpAtMs = Number(row.created_at);
		if (!Number.isFinite(signedUpAtMs)) {
			return;
		}
		const signedUpWeekStartMs = startOfUtcWeekMs(signedUpAtMs);
		await env.TURRET_DB.prepare(
			"INSERT OR IGNORE INTO turret_user_profile (user_id, signed_up_at_ms, signed_up_week_start_ms, created_at, updated_at) VALUES (?, ?, ?, ?, ?)"
		)
			.bind(userId, signedUpAtMs, signedUpWeekStartMs, now, now)
			.run();
	} catch {
		// ignore
	}
}
