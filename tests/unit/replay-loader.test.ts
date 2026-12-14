import assert from "node:assert/strict";
import test from "node:test";
import { z } from "zod";
import { ApiError } from "../../src/react-app/api";
import { loadReplayEvents } from "../../src/react-app/features/turret/session/replayLoader";

const requestLikeSchema = z.object({ url: z.string() });

test("a failed replay chunk rejects the load and cancels sibling requests without publishing progress", async (t) => {
	const signals: Array<AbortSignal> = [];
	const progress: Array<number> = [];
	t.mock.method(
		globalThis,
		"fetch",
		async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
			const signal = init?.signal;
			assert.ok(signal);
			signals.push(signal);
			const parsedRequest = requestLikeSchema.safeParse(input);
			const url = parsedRequest.success
				? parsedRequest.data.url
				: String(input);
			if (new URL(url, "https://app.test").pathname.endsWith("/0")) {
				return Response.json(
					{ error: "Chunk unavailable" },
					{ status: 500 }
				);
			}
			return new Promise<Response>((_resolve, reject) => {
				signal.addEventListener(
					"abort",
					() => reject(new DOMException("Aborted", "AbortError")),
					{ once: true }
				);
			});
		}
	);
	await assert.rejects(
		loadReplayEvents({
			sessionId: "session",
			seqs: [0, 1],
			signal: new AbortController().signal,
			onProgress: (loaded) => progress.push(loaded),
		}),
		(error) =>
			error instanceof ApiError &&
			error.status === 500 &&
			error.message === "Chunk unavailable"
	);
	assert.equal(signals.length, 2);
	assert.ok(signals.every((signal) => signal.aborted));
	assert.deepEqual(progress, []);
});
