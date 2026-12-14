import { useMemo, useRef } from "react";
import type { TurretWorkflow } from "../../../contracts/turret-outcomes";
import { ApiError } from "../../api";
import { getTurretContext } from "./context";
import { turretRecordOutcome } from "./ingest";

// A failure as a short code: the API error code, the HTTP status, or the kind
// of client failure. Never the message, which can contain user content.
export function outcomeFailureReason(cause: unknown): string {
	let reason = "error";
	if (cause instanceof ApiError) {
		reason = cause.code ?? `http_${cause.status}`;
	} else if (cause instanceof TypeError) {
		reason = "network";
	}
	return (
		reason
			.toLowerCase()
			.replaceAll(/[^a-z0-9_.-]/g, "_")
			.slice(0, 64) || "error"
	);
}

async function deliverOutcome(args: {
	sessionId: string;
	uploadToken: string;
	payload: {
		attemptId: string;
		workflow: TurretWorkflow;
		event: "started" | "failed" | "succeeded";
		ts: number;
		reason?: string;
	};
}) {
	try {
		await turretRecordOutcome(args);
	} catch {
		// Outcome telemetry is best effort and never interrupts the workflow.
	}
}

function send(
	workflow: TurretWorkflow,
	attemptId: string,
	event: "started" | "failed" | "succeeded",
	reason?: string
) {
	const turret = getTurretContext();
	if (!turret) {
		return;
	}
	void deliverOutcome({
		sessionId: turret.sessionId,
		uploadToken: turret.uploadToken,
		payload: { attemptId, workflow, event, ts: Date.now(), reason },
	});
}

// Measures attempts at one workflow from a component. `start` begins an
// attempt (repeated calls continue it); failures keep it open; success ends it,
// so the next `start` begins a new attempt. Attempts that never succeed are
// reported as failed or abandoned once idle.
export function useWorkflowOutcome(workflow: TurretWorkflow) {
	const attempt = useRef<string | null>(null);
	return useMemo(() => {
		function current() {
			if (!attempt.current) {
				attempt.current = crypto.randomUUID();
				send(workflow, attempt.current, "started");
			}
			return attempt.current;
		}
		return {
			start: () => {
				current();
			},
			failed: (cause: unknown) => {
				send(
					workflow,
					current(),
					"failed",
					outcomeFailureReason(cause)
				);
			},
			succeeded: () => {
				send(workflow, current(), "succeeded");
				attempt.current = null;
			},
		};
	}, [workflow]);
}
