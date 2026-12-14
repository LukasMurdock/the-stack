import type { ReleaseIo } from "../ci-wait.ts";
import {
	LIVE_CONFIRMATIONS_COUNT,
	parseHealth,
	readinessWarnings,
	ReleaseError,
	servedCommit,
} from "./release.ts";
import type { HealthRead } from "./release.ts";

// Between polls while production still serves the previous commit.
export const LIVE_POLL_INTERVAL_MS = 5000;
// Between the consecutive confirmations of the new commit.
export const LIVE_CONFIRM_INTERVAL_MS = 1000;
// One health request; the live deadline bounds the whole wait.
export const HEALTH_REQUEST_TIMEOUT_MS = 10_000;

// Node's fetch ignores RequestInit.cache; ask any cache on the way to revalidate.
const NO_CACHE_HEADERS = { "cache-control": "no-cache" };

function describeFetchError(cause: unknown): string {
	if (!(cause instanceof Error)) {
		return String(cause);
	}
	if (cause.name === "TimeoutError") {
		return `no response within ${HEALTH_REQUEST_TIMEOUT_MS / 1000} s`;
	}
	const inner: unknown = cause.cause;
	if (inner instanceof Error) {
		return `${cause.message}: ${inner.message}`;
	}
	return cause.message;
}

export async function readHealth(
	io: ReleaseIo,
	origin: string
): Promise<HealthRead> {
	try {
		const response = await io.fetch(`${origin}/api/health`, {
			headers: NO_CACHE_HEADERS,
			signal: AbortSignal.timeout(HEALTH_REQUEST_TIMEOUT_MS),
		});
		if (!response.ok) {
			return { kind: "unavailable", reason: `HTTP ${response.status}` };
		}
		return parseHealth(await response.text());
	} catch (error: unknown) {
		// Expected while a deploy propagates: keep polling, and report the
		// last reason if the live deadline passes.
		return { kind: "unavailable", reason: describeFetchError(error) };
	}
}

function describeHealth(health: HealthRead): string {
	if (health.kind === "unavailable") {
		return `no commit (${health.reason})`;
	}
	return health.commit ?? "no commit";
}

async function checkReadiness(io: ReleaseIo, origin: string): Promise<void> {
	let response: Response;
	try {
		response = await io.fetch(`${origin}/api/readiness`, {
			headers: NO_CACHE_HEADERS,
			signal: AbortSignal.timeout(HEALTH_REQUEST_TIMEOUT_MS),
		});
	} catch (error: unknown) {
		throw new ReleaseError(
			`/api/readiness failed: ${describeFetchError(error)}.`,
			{ cause: error }
		);
	}
	if (!response.ok) {
		throw new ReleaseError(`/api/readiness returned ${response.status}.`);
	}
	let body: string;
	try {
		body = await response.text();
	} catch (error: unknown) {
		// Readiness passed; its details only add warnings.
		io.log(
			`WARN: could not read /api/readiness: ${describeFetchError(error)}.`
		);
		return;
	}
	for (const warning of readinessWarnings(body)) {
		io.log(warning);
	}
}

export async function waitUntilLive(
	io: ReleaseIo,
	target: { readonly origin: string; readonly commit: string },
	liveTimeoutMs: number
): Promise<HealthRead> {
	const deadlineMs = io.nowMs() + liveTimeoutMs;
	let confirmationsCount = 0;
	for (;;) {
		const health = await readHealth(io, target.origin);
		if (servedCommit(health) === target.commit) {
			confirmationsCount += 1;
		} else {
			confirmationsCount = 0;
		}
		if (confirmationsCount >= LIVE_CONFIRMATIONS_COUNT) {
			await checkReadiness(io, target.origin);
			return health;
		}
		if (io.nowMs() >= deadlineMs) {
			throw new ReleaseError(
				`Production serves ${describeHealth(health)}; expected ${target.commit}.`
			);
		}
		if (confirmationsCount > 0) {
			await io.sleep(LIVE_CONFIRM_INTERVAL_MS);
		} else {
			await io.sleep(LIVE_POLL_INTERVAL_MS);
		}
	}
}
