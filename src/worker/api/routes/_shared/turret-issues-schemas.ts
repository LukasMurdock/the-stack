import { z } from "@hono/zod-openapi";
import {
	turretIssuePrioritySchema,
	turretIssueStatusSchema,
	turretRequestBreadcrumbSchema,
	turretRequestSpanSchema,
} from "../../../../contracts/turret";

export const IssueStatusSchema = turretIssueStatusSchema;

export const IssueSampleSchema = z
	.object({
		errorId: z.string().nullable(),
		sessionId: z.string().nullable(),
		source: z.string().nullable(),
		message: z.string().nullable(),
		ts: z.number().nullable(),
	})
	.openapi("TurretIssueSample");

// Resolution is a claim that later occurrences can disprove.
export const issueResolutionFields = {
	resolvedAt: z.number().nullable(),
	regressedAt: z.number().nullable(),
	resolvedInVersionId: z.string().nullable(),
};

export const IssueLinkSchema = z
	.object({
		id: z.string(),
		url: z.string(),
		createdBy: z.string(),
		createdAt: z.number(),
	})
	.openapi("TurretIssueLink");

export const IssueDeploymentSchema = z
	.object({
		deploymentId: z.string().nullable(),
		occurrences: z.number(),
		firstSeenAt: z.number(),
		lastSeenAt: z.number(),
	})
	.openapi("TurretIssueDeployment");

// Sessions, users, and organizations are distinct impact measures. A refresh
// starts a new replay session, so users count distinct session owners.
// Organization membership lives in the core database and is not joined here.

export const IssueDetailSchema = z
	.object({
		fingerprint: z.string(),
		status: IssueStatusSchema,
		title: z.string().nullable(),
		firstSeenAt: z.number(),
		lastSeenAt: z.number(),
		occurrencesTotal: z.number(),
		sessionsAffectedTotal: z.number(),
		// Feedback reports linked to the issue.
		reportsTotal: z.number(),
		usersAffectedTotal: z.number(),
		priority: turretIssuePrioritySchema,
		assigneeId: z.string().nullable(),
		links: z.array(IssueLinkSchema),
		...issueResolutionFields,
		sample: IssueSampleSchema,
		// The occurrence an investigation opens first: the latest one with a
		// playable replay, otherwise the latest occurrence. Issues promoted from
		// feedback may have no error occurrences.
		representativeErrorId: z.string().nullable(),
		// Most recent deployments first; unknown deployments group as null.
		deployments: z.array(IssueDeploymentSchema),
	})
	.openapi("TurretIssueDetail");

export const IssueDetailResponseSchema = z
	.object({
		issue: IssueDetailSchema,
		// The deployment serving this request, if the runtime reports one.
		currentDeploymentId: z.string().nullable(),
	})
	.openapi("TurretIssueDetailResponse");

export const IssueOccurrenceRowSchema = z.object({
	id: z.string(),
	sessionId: z.string().nullable(),
	ts: z.number(),
	source: z.string(),
	message: z.string().nullable(),
	stack: z.string().nullable(),
	extraJson: z.string().nullable(),
	replayAvailable: z.union([z.number(), z.boolean()]),
	newerId: z.string().nullable(),
	olderId: z.string().nullable(),
});

export const IssueOccurrenceCorrelationSchema = z
	.object({
		requestId: z.string().nullable(),
		rayId: z.string().nullable(),
		workerVersion: z.string().nullable(),
		method: z.string().nullable(),
		route: z.string().nullable(),
		status: z.number().nullable(),
	})
	.openapi("TurretIssueOccurrenceCorrelation");

export const IssueOccurrenceResponseSchema = z
	.object({
		occurrence: IssueOccurrenceRowSchema.extend({
			replayAvailable: z.boolean(),
			correlation: IssueOccurrenceCorrelationSchema,
		}).openapi("TurretIssueOccurrence"),
		request: turretRequestBreadcrumbSchema.nullable(),
		requestSpans: z.array(turretRequestSpanSchema),
	})
	.openapi("TurretIssueOccurrenceResponse");
