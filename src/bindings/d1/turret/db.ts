import { drizzle } from "drizzle-orm/d1";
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
} from "./schema";

const turretSchema = {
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

function makeTurretDb(db: D1Database) {
	return drizzle(db, { schema: turretSchema, casing: "snake_case" });
}

type TurretDb = ReturnType<typeof makeTurretDb>;

export { makeTurretDb };
export type { TurretDb };
