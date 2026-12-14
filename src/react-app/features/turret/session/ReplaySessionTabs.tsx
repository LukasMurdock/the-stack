import {
	Empty,
	EmptyContent,
	EmptyDescription,
	EmptyHeader,
	EmptyTitle,
} from "@/components/ui/empty";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type {
	TurretReplaySessionError,
	TurretReplaySessionFeedback,
	TurretRequestBreadcrumb,
	TurretRequestSpan,
} from "../queries";
import type { ReplayConsoleItem } from "./useReplayPlayer";
import {
	ConsoleTabBody,
	ErrorsTabBody,
	FeedbackTabBody,
	MetaTabBody,
	PerfTabBody,
} from "./ReplaySessionTabPanels";
import type { ReplaySessionMeta } from "./ReplaySessionTabPanels";

export function ReplaySessionTabs(props: {
	metaLoading: boolean;
	metaError: boolean;
	session: ReplaySessionMeta | undefined;
	chunkIndexCount: number;
	errorsLoading: boolean;
	errorsError: boolean;
	errors: Array<TurretReplaySessionError>;
	feedbackLoading: boolean;
	feedbackError: boolean;
	feedback: Array<TurretReplaySessionFeedback>;
	consoleItems: Array<ReplayConsoleItem>;
	breadcrumbsLoading: boolean;
	breadcrumbsError: boolean;
	breadcrumbs: Array<TurretRequestBreadcrumb>;
	spansLoading: boolean;
	spansError: boolean;
	spansByBreadcrumbId: Record<string, Array<TurretRequestSpan>>;
	spansHasMore: boolean;
	breadcrumbsOffset: number;
	breadcrumbsLimit: number;
	setBreadcrumbsOffset: (offset: number) => void;
	replayReady: boolean;
	onSeek: (ts: number) => void;
	onOpenAllFeedback: () => void;
}) {
	return (
		<Tabs defaultValue="meta">
			<TabsList>
				<TabsTrigger value="meta">Metadata</TabsTrigger>
				<TabsTrigger value="errors">Errors</TabsTrigger>
				<TabsTrigger value="feedback">Feedback</TabsTrigger>
				<TabsTrigger value="console">Console</TabsTrigger>
				<TabsTrigger value="issues">Issues</TabsTrigger>
				<TabsTrigger value="perf">Performance</TabsTrigger>
			</TabsList>

			<TabsContent value="meta" className="mt-4">
				<Card>
					<CardHeader>
						<CardTitle>Replay session metadata</CardTitle>
					</CardHeader>
					<CardContent className="space-y-2 text-sm">
						<MetaTabBody
							isLoading={props.metaLoading}
							isError={props.metaError}
							session={props.session}
							chunkIndexCount={props.chunkIndexCount}
						/>
					</CardContent>
				</Card>
			</TabsContent>

			<TabsContent value="errors" className="mt-4">
				<Card>
					<CardHeader>
						<CardTitle>Errors</CardTitle>
					</CardHeader>
					<CardContent className="space-y-2">
						<ErrorsTabBody
							isLoading={props.errorsLoading}
							isError={props.errorsError}
							errors={props.errors}
							replayReady={props.replayReady}
							onSeek={props.onSeek}
						/>
					</CardContent>
				</Card>
			</TabsContent>

			<TabsContent value="feedback" className="mt-4">
				<Card>
					<CardHeader>
						<CardTitle>Feedback</CardTitle>
					</CardHeader>
					<CardContent className="space-y-2">
						<FeedbackTabBody
							isLoading={props.feedbackLoading}
							isError={props.feedbackError}
							feedback={props.feedback}
							replayReady={props.replayReady}
							onSeek={props.onSeek}
							onOpenAllFeedback={props.onOpenAllFeedback}
						/>
					</CardContent>
				</Card>
			</TabsContent>

			<TabsContent value="console" className="mt-4">
				<Card>
					<CardHeader>
						<CardTitle>Console</CardTitle>
					</CardHeader>
					<CardContent className="space-y-2">
						<ConsoleTabBody
							replayReady={props.replayReady}
							consoleItems={props.consoleItems}
							onSeek={props.onSeek}
						/>
					</CardContent>
				</Card>
			</TabsContent>

			<TabsContent value="issues" className="mt-4">
				<Card>
					<CardHeader>
						<CardTitle>Issues</CardTitle>
					</CardHeader>
					<CardContent>
						<Empty>
							<EmptyHeader>
								<EmptyTitle>Coming next</EmptyTitle>
								<EmptyDescription>
									Issue grouping, fingerprints, and trend
									charts.
								</EmptyDescription>
							</EmptyHeader>
							<EmptyContent />
						</Empty>
					</CardContent>
				</Card>
			</TabsContent>

			<TabsContent value="perf" className="mt-4">
				<Card>
					<CardHeader>
						<CardTitle>Performance</CardTitle>
					</CardHeader>
					<CardContent className="space-y-2">
						<PerfTabBody
							breadcrumbsLoading={props.breadcrumbsLoading}
							breadcrumbsError={props.breadcrumbsError}
							breadcrumbs={props.breadcrumbs}
							spansLoading={props.spansLoading}
							spansError={props.spansError}
							spansByBreadcrumbId={props.spansByBreadcrumbId}
							spansHasMore={props.spansHasMore}
							breadcrumbsOffset={props.breadcrumbsOffset}
							breadcrumbsLimit={props.breadcrumbsLimit}
							setBreadcrumbsOffset={props.setBreadcrumbsOffset}
							replayReady={props.replayReady}
							onSeek={props.onSeek}
						/>
					</CardContent>
				</Card>
			</TabsContent>
		</Tabs>
	);
}
