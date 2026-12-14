import { Bug, Lightbulb, MessageSquare, Sparkles } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type { z } from "zod";
import type {
	turretFeedbackKindSchema,
	turretFeedbackStatusSchema,
} from "@/contracts/turret";
import type { Tone } from "../../../ui/tone";
import type {
	TurretFeedbackItem as Report,
	turretFeedbackQueryOptions,
} from "../queries";

export type { Report };
export type Status = z.infer<typeof turretFeedbackStatusSchema>;
export type Kind = z.infer<typeof turretFeedbackKindSchema>;
export type InboxSearch = {
	status: Status;
	kind?: Kind;
	q: string;
	id?: string;
	offset: number;
};

export const statusLabels = {
	open: "New",
	triaged: "Triaged",
	resolved: "Resolved",
} satisfies Record<Status, string>;

export const statusTones = {
	open: "waiting",
	triaged: "working",
	resolved: "done",
} satisfies Record<Status, Tone>;

// Status owns the state colors; only a bug, which may need action now, takes
// one on top of its icon.
export const kinds = {
	bug: { label: "Bug", icon: Bug, tone: "stopped" },
	idea: { label: "Idea", icon: Lightbulb, tone: "neutral" },
	praise: { label: "Praise", icon: Sparkles, tone: "neutral" },
	other: { label: "Note", icon: MessageSquare, tone: "neutral" },
} satisfies Record<Kind, { label: string; icon: LucideIcon; tone: Tone }>;

export const INBOX = "/ts_admin/turret/feedback";
export const focusRing =
	"rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring";
export const WIDE = "(min-width: 64rem)";
export const SHORTCUTS_KEY = "feedback-shortcuts";
export const STATUS_MUTATION = ["turret-feedback-status"];
export const NO_REPORTS: Array<Report> = [];

export const reporterOf = (report: Report) => report.userEmail ?? report.userId;

export type ListKey = ReturnType<typeof turretFeedbackQueryOptions>["queryKey"];

export type Decided = {
	report: Report;
	index: number;
	to: Status;
	// Where it was decided, which undo returns to.
	search: InboxSearch;
	key: ListKey;
};

export type IssuedDecision = Decided & { fingerprint: string };

export function readShortcuts(): boolean {
	try {
		return window.localStorage.getItem(SHORTCUTS_KEY) !== "off";
	} catch {
		return true;
	}
}

export function writeShortcuts(enabled: boolean): void {
	try {
		window.localStorage.setItem(SHORTCUTS_KEY, enabled ? "on" : "off");
	} catch {
		// Remembered for this visit only.
	}
}
