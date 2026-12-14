import { coreSchema } from "../../src/bindings/d1/core/schema";
import {
	turretIssueActivity,
	turretIssueFeedback,
	turretIssueLinks,
	turretIssueState,
	turretOutcomeAttempts,
	turretRequestBreadcrumbs,
	turretRequestSpans,
	turretSessionChunks,
	turretSessionErrors,
	turretSessions,
	turretUserActivityWeekly,
	turretUserFeedback,
	turretUserProfile,
} from "../../src/bindings/d1/turret/schema";

export const allCoreSchema = coreSchema;

export const allTurretSchema = {
	turretIssueActivity,
	turretIssueFeedback,
	turretIssueLinks,
	turretIssueState,
	turretOutcomeAttempts,
	turretRequestBreadcrumbs,
	turretRequestSpans,
	turretSessionChunks,
	turretSessionErrors,
	turretSessions,
	turretUserActivityWeekly,
	turretUserFeedback,
	turretUserProfile,
};
