import { z } from "zod";
import { getTurretContext } from "./context";
import { turretReportReplaySessionError } from "./ingest";

type ErrorReportSource = "react-query" | "router" | "window";

type ErrorReportExtra = {
	kind?: string;
	filename?: string;
	lineno?: number;
	colno?: number;
	href?: string;
	componentStack?: string | null;
	queryKey?: ReadonlyArray<unknown>;
	mutationKey?: ReadonlyArray<unknown>;
};

type ReportErrorOptions = {
	source: ErrorReportSource;
	tags?: Record<string, string>;
	extra?: ErrorReportExtra;
};

type NormalizedError = {
	message: string;
	stack?: string;
};

function normalizeError(cause: unknown): NormalizedError {
	if (cause instanceof Error) {
		return {
			message: cause.message,
			stack: cause.stack,
		};
	}
	const message = z.string().safeParse(cause);
	return { message: message.success ? message.data : "Unknown error" };
}

async function deliverErrorReport(
	args: Parameters<typeof turretReportReplaySessionError>[0]
): Promise<void> {
	try {
		await turretReportReplaySessionError(args);
	} catch {
		// Error reporting is best effort and never interrupts the page.
	}
}

function reportError(cause: unknown, options: ReportErrorOptions): void {
	const turret = getTurretContext();
	if (!turret) {
		return;
	}

	const { message, stack } = normalizeError(cause);
	const ts = turret.lastRrwebTsMs ?? Date.now();

	void deliverErrorReport({
		sessionId: turret.sessionId,
		uploadToken: turret.uploadToken,
		payload: {
			ts,
			source: options.source,
			message,
			stack,
			extra: {
				...options.extra,
				...options.tags,
			},
		},
	});
}

function initErrorTracking(): void {
	window.addEventListener("error", (ev) => {
		reportError(ev.error ?? ev.message, {
			source: "window",
			extra: {
				kind: "error",
				filename: ev.filename,
				lineno: ev.lineno,
				colno: ev.colno,
			},
		});
	});

	window.addEventListener("unhandledrejection", (ev) => {
		reportError(ev.reason, {
			source: "window",
			extra: { kind: "unhandledrejection" },
		});
	});
}

export { initErrorTracking, reportError };
export type { ErrorReportSource, ReportErrorOptions };
