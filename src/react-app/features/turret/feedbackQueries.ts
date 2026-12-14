import type { InferRequestType } from "hono/client";
import { mutationOptions, queryOptions } from "@tanstack/react-query";
import type { QueryClient } from "@tanstack/react-query";
import { apiClient, jsonOrThrow } from "../../api";

const turret = apiClient.internal.turret;
const replaySession = turret["replay-session"][":id"];
const feedbackIssue = turret.feedback[":id"].issue;

export const turretKeys = {
	issues: ["turret", "issues"] as const,
	issue: (fingerprint: string) => ["turret", "issue", fingerprint] as const,
	feedback: ["turret", "feedback"] as const,
	sessions: ["turret", "session"] as const,
};

export const turretFeedbackQueryOptions = (
	input: InferRequestType<typeof turret.feedback.$get>["query"]
) =>
	queryOptions({
		queryKey: [...turretKeys.feedback, input],
		queryFn: async ({ signal }) =>
			jsonOrThrow(
				await turret.feedback.$get(
					{ query: input },
					{ init: { signal } }
				)
			),
		retry: false,
	});

export const turretReplaySessionFeedbackQueryOptions = (
	sessionId: string,
	input?: InferRequestType<typeof replaySession.feedback.$get>["query"]
) =>
	queryOptions({
		queryKey: [...turretKeys.sessions, sessionId, "feedback", input],
		queryFn: async ({ signal }) =>
			jsonOrThrow(
				await replaySession.feedback.$get(
					{
						param: { id: encodeURIComponent(sessionId) },
						query: input ?? {},
					},
					{ init: { signal } }
				)
			),
		retry: false,
	});

export function turretFeedbackStatusMutation(queryClient: QueryClient) {
	return mutationOptions({
		mutationFn: async (
			input: { id: string } & InferRequestType<
				(typeof turret.feedback)[":id"]["$patch"]
			>["json"]
		) =>
			jsonOrThrow(
				await turret.feedback[":id"].$patch({
					param: { id: encodeURIComponent(input.id) },
					json: { status: input.status },
				})
			),
		onSuccess: async () => {
			await Promise.all([
				queryClient.invalidateQueries({
					queryKey: turretKeys.feedback,
				}),
				queryClient.invalidateQueries({
					queryKey: turretKeys.sessions,
				}),
			]);
		},
	});
}

// Linking changes a report, the issue it leaves, and the issue it joins, so
// every issue and feedback reader refreshes.
async function invalidateFeedbackLinks(queryClient: QueryClient) {
	await Promise.all([
		queryClient.invalidateQueries({ queryKey: turretKeys.feedback }),
		queryClient.invalidateQueries({ queryKey: turretKeys.issues }),
		queryClient.invalidateQueries({ queryKey: ["turret", "issue"] }),
		queryClient.invalidateQueries({ queryKey: turretKeys.sessions }),
	]);
}

export function turretFeedbackIssueMutation(queryClient: QueryClient) {
	return mutationOptions({
		mutationFn: async (
			input:
				| { action: "promote"; feedbackId: string }
				| {
						action: "link";
						feedbackId: string;
						issueFingerprint: string;
				  }
				| { action: "unlink"; feedbackId: string }
		) => {
			const param = { id: encodeURIComponent(input.feedbackId) };
			switch (input.action) {
				case "promote":
					return jsonOrThrow(await feedbackIssue.$post({ param }));
				case "link":
					return jsonOrThrow(
						await feedbackIssue.$put({
							param,
							json: { issueFingerprint: input.issueFingerprint },
						})
					);
				case "unlink":
					await jsonOrThrow(await feedbackIssue.$delete({ param }));
					return { issueFingerprint: null };
			}
		},
		onSuccess: () => invalidateFeedbackLinks(queryClient),
	});
}
