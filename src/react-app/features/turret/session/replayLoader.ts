import { z } from "zod";
import { isRecord } from "@/lib/isRecord";
import type { eventWithTime } from "@rrweb/types";

import { apiClient, jsonOrThrow } from "../../../api";
import { turretReplayChunkSchema } from "../../../../contracts/turret";

export const REPLAY_CHUNK_CONCURRENCY = 6;

export function isAbortError(cause: unknown): boolean {
	return cause instanceof Error && cause.name === "AbortError";
}

const replayEventEnvelopeSchema = z.object({
	type: z.number().int().min(0).max(7),
	timestamp: z.number().finite(),
});

const replayEventSchema = z.custom<eventWithTime>(
	(value) =>
		isRecord(value) &&
		"data" in value &&
		replayEventEnvelopeSchema.safeParse(value).success,
	"Invalid replay event envelope"
);

export function decodeReplayEvents(
	events: Array<unknown>
): Array<eventWithTime> {
	const parsed = z.array(replayEventSchema).safeParse(events);
	if (!parsed.success) {
		throw new Error("Invalid replay event envelope");
	}
	return parsed.data;
}

export async function loadReplayEvents(input: {
	sessionId: string;
	seqs: Array<number>;
	signal: AbortSignal;
	onProgress: (loaded: number, total: number) => void;
}): Promise<Array<eventWithTime>> {
	const { sessionId, seqs, signal, onProgress } = input;
	const total = seqs.length;
	if (total === 0) {
		return [];
	}

	const results: Array<Array<eventWithTime>> = Array.from(
		{ length: total },
		() => []
	);
	const loadController = new AbortController();
	const abortLoad = () => loadController.abort();
	signal.addEventListener("abort", abortLoad);

	let nextIndex = 0;
	let loaded = 0;
	const workerCount = Math.min(REPLAY_CHUNK_CONCURRENCY, total);

	try {
		await Promise.all(
			Array.from({ length: workerCount }, async () => {
				while (!signal.aborted && !loadController.signal.aborted) {
					const index = nextIndex;
					nextIndex += 1;
					if (index >= total) {
						return;
					}

					const seq = seqs[index];
					const payload = await jsonOrThrow(
						await apiClient.internal.turret["replay-session"][
							":id"
						].chunk[":seq"].$get(
							{
								param: {
									id: encodeURIComponent(sessionId),
									seq: String(seq),
								},
							},
							{ init: { signal: loadController.signal } }
						),
						turretReplayChunkSchema
					);

					if (signal.aborted || loadController.signal.aborted) {
						return;
					}

					if (payload && Array.isArray(payload.events)) {
						results[index] = decodeReplayEvents(payload.events);
					}

					loaded += 1;
					onProgress(loaded, total);
				}
			})
		);
	} catch (error) {
		if (!isAbortError(error)) {
			loadController.abort();
		}
		throw error;
	} finally {
		signal.removeEventListener("abort", abortLoad);
	}

	return results.flat();
}
