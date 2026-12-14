import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import {
	turretFeedbackIssueMutation,
	turretFeedbackStatusMutation,
	turretKeys,
} from "../queries";
import { INBOX, STATUS_MUTATION } from "./feedbackTypes";
import type {
	Decided,
	InboxSearch,
	IssuedDecision,
	ListKey,
	Report,
	Status,
} from "./feedbackTypes";

export function useFeedbackDecisions(args: {
	search: InboxSearch;
	listKey: ListKey;
	reports: Array<Report>;
	stale: boolean;
	go: (change: Partial<InboxSearch>, replace?: boolean) => void;
	setMoving: (next: { from: string; to?: string } | null) => void;
	scheduleRefocus: (target: "list" | "reader" | null) => void;
	focusOrigin: () => "list" | "reader" | null;
	focusReader: () => void;
}) {
	const {
		search,
		listKey,
		reports,
		stale,
		go,
		setMoving,
		scheduleRefocus,
		focusOrigin,
		focusReader,
	} = args;
	const navigate = useNavigate();
	const queryClient = useQueryClient();

	const {
		mutate: saveStatus,
		mutateAsync: saveDecision,
		isPending: saving,
	} = useMutation({
		...turretFeedbackStatusMutation(queryClient),
		mutationKey: STATUS_MUTATION,
		onSuccess: undefined,
		// Only the last of a quick run of decisions refetches, so an answer
		// read between them can't bring a decided report back.
		onSettled: () => {
			if (
				queryClient.isMutating({ mutationKey: STATUS_MUTATION }) === 1
			) {
				void queryClient.invalidateQueries({
					queryKey: turretKeys.feedback,
				});
			}
		},
	});
	const {
		mutate: mutateIssue,
		isPending: issuePending,
		variables: issueVariables,
		error: issueError,
	} = useMutation(turretFeedbackIssueMutation(queryClient));

	const [done, setDone] = useState<Decided | null>(null);
	const [failure, setFailure] = useState<{
		id: string;
		message: string;
	}>();
	const [toastHeld, setToastHeld] = useState(false);
	const [issued, setIssued] = useState<IssuedDecision | null>(null);
	if (!done && !issued && toastHeld) {
		setToastHeld(false);
	}
	useEffect(() => {
		if ((!done && !issued) || toastHeld) {
			return;
		}
		const timer = setTimeout(() => {
			setDone(null);
			setIssued(null);
		}, 8000);
		return () => clearTimeout(timer);
	}, [done, issued, toastHeld]);

	// A decision as the list shows it: the report leaves this status and
	// counts toward the next, or comes back to where it was.
	const remove = useCallback(
		(report: Report, to: Status) =>
			queryClient.setQueryData(listKey, (old) =>
				old
					? {
							...old,
							feedback: old.feedback.filter(
								({ id }) => id !== report.id
							),
							counts: {
								...old.counts,
								[report.status]: old.counts[report.status] - 1,
								[to]: old.counts[to] + 1,
							},
						}
					: old
			),
		[listKey, queryClient]
	);
	const restore = useCallback(
		(report: Report, from: Status, index: number, key: ListKey) =>
			queryClient.setQueryData(key, (old) =>
				old
					? {
							...old,
							feedback: [
								...old.feedback.slice(0, index),
								report,
								...old.feedback.slice(index),
							],
							counts: {
								...old.counts,
								[from]: old.counts[from] - 1,
								[report.status]: old.counts[report.status] + 1,
							},
						}
					: old
			),
		[queryClient]
	);

	const decide = useCallback(
		(report: Report, to: Status) => {
			if (stale || report.status === to) {
				return;
			}
			const index = reports.findIndex(({ id }) => id === report.id);
			if (index < 0) {
				return;
			}
			const next = reports[index + 1] ?? reports[index - 1];
			scheduleRefocus(focusOrigin());
			setFailure(undefined);
			void queryClient.cancelQueries({ queryKey: listKey });
			remove(report, to);
			setIssued(null);
			setDone({ report, index, to, search, key: listKey });
			setMoving({ from: report.id, to: next?.id });
			go({ id: next?.id }, true);
			// A promise, because a callback passed to mutate only runs for the
			// latest call, and any decision in a quick run can be the one to fail.
			void (async () => {
				try {
					await saveDecision({ id: report.id, status: to });
				} catch (error) {
					const message =
						error instanceof Error
							? error.message
							: "Could not save status.";
					restore(report, to, index, listKey);
					setMoving(null);
					setDone(null);
					setFailure({ id: report.id, message });
					go({ id: report.id }, true);
				}
			})();
		},
		[
			focusOrigin,
			go,
			listKey,
			queryClient,
			remove,
			reports,
			restore,
			saveDecision,
			scheduleRefocus,
			search,
			setMoving,
			stale,
		]
	);

	const undo = useCallback(() => {
		if (!done) {
			return;
		}
		const { report, index, to, key } = done;
		scheduleRefocus("reader");
		setMoving(null);
		setDone(null);
		setFailure(undefined);
		void queryClient.cancelQueries({ queryKey: key });
		restore(report, to, index, key);
		void navigate({
			to: INBOX,
			search: { ...done.search, id: report.id },
			replace: true,
		});
		saveStatus(
			{ id: report.id, status: report.status },
			{
				onError: (error) =>
					setFailure({ id: report.id, message: error.message }),
			}
		);
	}, [
		done,
		navigate,
		queryClient,
		restore,
		saveStatus,
		scheduleRefocus,
		setMoving,
	]);

	// Making an issue triages the report, so it leaves New and the next opens,
	// with the issue a click away and the same undo as any decision.
	const createIssue = useCallback(
		(report: Report) => {
			const index = reports.findIndex(({ id }) => id === report.id);
			const next = reports[index + 1] ?? reports[index - 1];
			const leaves = report.status === "open";
			setDone(null);
			setIssued(null);
			if (leaves) {
				scheduleRefocus(focusOrigin());
				setMoving({ from: report.id, to: next?.id });
			}
			mutateIssue(
				{ action: "promote", feedbackId: report.id },
				{
					onSuccess: ({ issueFingerprint }) => {
						if (!issueFingerprint) {
							return;
						}
						setDone(null);
						setIssued({
							fingerprint: issueFingerprint,
							report,
							index,
							to: leaves ? "triaged" : report.status,
							search,
							key: listKey,
						});
						if (leaves) {
							go({ id: next?.id }, true);
						}
					},
					onError: () => {
						scheduleRefocus(null);
						setMoving(null);
					},
				}
			);
		},
		[
			focusOrigin,
			go,
			listKey,
			mutateIssue,
			reports,
			scheduleRefocus,
			search,
			setMoving,
		]
	);

	// Takes the issue back, which ends it if this report was all it had.
	const undoIssue = useCallback(() => {
		if (!issued) {
			return;
		}
		const { report, index, to, key } = issued;
		const left = report.status !== to;
		setIssued(null);
		setMoving(null);
		// The toast with focus is going, and if the report isn't coming back from
		// elsewhere, nothing else will move focus.
		if (left) {
			scheduleRefocus("reader");
		} else {
			focusReader();
		}
		// A failed undo leaves the report as it was, so it opens there, saying so.
		const failed = (error: Error) => {
			setFailure({
				id: report.id,
				message: `Couldn't undo: ${error.message}`,
			});
			void navigate({
				to: INBOX,
				search: { ...issued.search, status: to, id: report.id },
				replace: true,
			});
		};
		mutateIssue(
			{ action: "unlink", feedbackId: report.id },
			{
				onError: failed,
				onSuccess: () => {
					if (!left) {
						return;
					}
					void queryClient.cancelQueries({ queryKey: key });
					restore(report, to, index, key);
					void navigate({
						to: INBOX,
						search: { ...issued.search, id: report.id },
						replace: true,
					});
					saveStatus(
						{ id: report.id, status: report.status },
						{ onError: failed }
					);
				},
			}
		);
	}, [
		focusReader,
		issued,
		mutateIssue,
		navigate,
		queryClient,
		restore,
		saveStatus,
		scheduleRefocus,
		setMoving,
	]);

	const undoLast = useCallback(() => {
		if (issued) {
			undoIssue();
		} else {
			undo();
		}
	}, [issued, undo, undoIssue]);

	return {
		issuePending,
		issueVariables,
		issueError,
		deciding: issuePending || saving,
		done,
		setDone,
		issued,
		setIssued,
		failure,
		setFailure,
		setToastHeld,
		decide,
		undo,
		createIssue,
		undoIssue,
		undoLast,
	};
}
