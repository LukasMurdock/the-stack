import { sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { AnySQLiteColumn } from "drizzle-orm/sqlite-core";
import { z } from "@hono/zod-openapi";
import {
	turretIssueFeedback,
	turretUserFeedback,
} from "../../../../bindings/d1/turret/schema";
import {
	turretFeedbackKindSchema,
	turretFeedbackStatusSchema,
} from "../../../../contracts/turret";
import { playableReplay } from "../../../turret/retention";
import { adminErrorResponseSchema } from "./admin-auth";

export const FeedbackStatusSchema = turretFeedbackStatusSchema;
export const FeedbackKindSchema = turretFeedbackKindSchema;

export const FeedbackItemSchema = z
	.object({
		id: z.string(),
		sessionId: z.string(),
		userId: z.string(),
		userEmail: z.string().nullable(),
		ts: z.number(),
		url: z.string().nullable(),
		kind: FeedbackKindSchema,
		message: z.string(),
		contact: z.string().nullable(),
		status: FeedbackStatusSchema,
		// A report outlives its replay, so each says whether there's one to watch.
		replayAvailable: z.boolean(),
		// The issue this report is evidence for, if any.
		issueFingerprint: z.string().nullable(),
		createdAt: z.number(),
		updatedAt: z.number(),
	})
	.openapi("TurretFeedbackItem");

type FeedbackProjectionField = SQL | SQL.Aliased | AnySQLiteColumn;

// Dates are deliberately milliseconds on this API. SQL expressions bypass the
// table's Date decoder; all readers share this explicit public projection.
export const feedbackProjection = (now: number) =>
	({
		id: turretUserFeedback.id,
		sessionId: turretUserFeedback.sessionId,
		userId: turretUserFeedback.userId,
		userEmail: turretUserFeedback.userEmail,
		ts: sql<number>`${turretUserFeedback.ts}`,
		url: turretUserFeedback.url,
		kind: turretUserFeedback.kind,
		message: turretUserFeedback.message,
		contact: turretUserFeedback.contact,
		status: turretUserFeedback.status,
		issueFingerprint: sql<string | null>`(
		SELECT ${turretIssueFeedback.fingerprint} FROM ${turretIssueFeedback}
		WHERE ${turretIssueFeedback.feedbackId} = ${turretUserFeedback.id}
	)`,
		createdAt: sql<number>`${turretUserFeedback.createdAt}`,
		updatedAt: sql<number>`${turretUserFeedback.updatedAt}`,
		replayAvailable:
			sql`${playableReplay("turret_user_feedback.session_id", now)}`.mapWith(
				Boolean
			),
	}) satisfies Record<
		keyof z.infer<typeof FeedbackItemSchema>,
		FeedbackProjectionField
	>;

export const FeedbackIssueLinkResponseSchema = z
	.object({ issueFingerprint: z.string() })
	.openapi("TurretFeedbackIssueLink");

export const feedbackNotFound = {
	404: {
		description: "Feedback or issue not found",
		content: {
			"application/json": { schema: adminErrorResponseSchema },
		},
	},
};

export const FeedbackListResponseSchema = z
	.object({
		feedback: z.array(FeedbackItemSchema),
		limit: z.number(),
		offset: z.number(),
	})
	.openapi("TurretFeedbackListResponse");

// The list, and how many reports match its filters in each status, for the
// inbox's tabs.
export const FeedbackInboxResponseSchema = FeedbackListResponseSchema.extend({
	counts: z.object({
		open: z.number(),
		triaged: z.number(),
		resolved: z.number(),
	}),
}).openapi("TurretFeedbackInboxResponse");
