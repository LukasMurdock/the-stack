import type { InferRequestType, InferResponseType } from "hono/client";
import type { apiClient } from "../../api";

type TurretClient = (typeof apiClient)["internal"]["turret"];
type ReplaySessionClient = TurretClient["replay-session"][":id"];
type IssueClient = TurretClient["issue"][":fingerprint"];

export type TurretReplaySessionsQuery = InferRequestType<
	TurretClient["replay-sessions"]["$get"]
>["query"];
export type TurretSummary = InferResponseType<
	TurretClient["summary"]["$get"],
	200
>;
export type TurretComplianceUpdate = InferRequestType<
	TurretClient["compliance"]["$put"]
>["json"];
export type TurretIssueStatus = NonNullable<
	InferRequestType<IssueClient["$patch"]>["json"]["status"]
>;
export type TurretFeedbackStatus = InferRequestType<
	TurretClient["feedback"][":id"]["$patch"]
>["json"]["status"];
export type TurretFeedbackKind = InferResponseType<
	TurretClient["feedback"]["$get"],
	200
>["feedback"][number]["kind"];
export type TurretRequestBreadcrumb = InferResponseType<
	ReplaySessionClient["breadcrumbs"]["$get"],
	200
>["breadcrumbs"][number];
export type TurretIssueOccurrence = InferResponseType<
	IssueClient["event"][":errorId"]["$get"],
	200
>;
export type TurretReplaySessionError = InferResponseType<
	ReplaySessionClient["errors"]["$get"],
	200
>["errors"][number];
export type TurretFeedbackItem = InferResponseType<
	TurretClient["feedback"]["$get"],
	200
>["feedback"][number];
export type TurretReplaySessionFeedback = InferResponseType<
	ReplaySessionClient["feedback"]["$get"],
	200
>["feedback"][number];
export type TurretIssueReport = InferResponseType<
	IssueClient["reports"]["$get"],
	200
>["reports"][number];
export type TurretIssueActivity = InferResponseType<
	IssueClient["activity"]["$get"],
	200
>["activity"][number];
export type TurretIssueRecovery = NonNullable<
	InferResponseType<IssueClient["recovery"]["$get"], 200>["recovery"]
>;
export type TurretAssignee = InferResponseType<
	TurretClient["assignees"]["$get"],
	200
>["assignees"][number];
export type TurretRequestSpan = InferResponseType<
	ReplaySessionClient["spans"]["$get"],
	200
>["spansByBreadcrumbId"][string][number];
