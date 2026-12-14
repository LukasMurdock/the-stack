import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@/components/ui/table";

export type DashboardSessionSummary = {
	sessionId: string;
	userId: string;
	userEmail: string | null;
	startedAt: string;
	country?: string | null;
	colo?: string | null;
	userAgent?: string | null;
	captureBlocked: boolean;
	hasError: boolean;
};

function formatUserDevice(uaRaw: string | null | undefined): string {
	const ua = uaRaw ?? "";
	if (!ua) {
		return "-";
	}
	const isIOS = /iPhone|iPad|iPod/i.test(ua);
	const isAndroid = /Android/i.test(ua);
	const isMac = /Macintosh/i.test(ua);
	const isWindows = /Windows/i.test(ua);
	const isLinux = /Linux/i.test(ua) && !isAndroid;

	let os: string;
	if (isIOS) {
		os = "iOS";
	} else if (isAndroid) {
		os = "Android";
	} else if (isMac) {
		os = "Mac";
	} else if (isWindows) {
		os = "Windows";
	} else if (isLinux) {
		os = "Linux";
	} else {
		os = "Other";
	}

	let browser: string;
	if (/Edg\//.test(ua)) {
		browser = "Edge";
	} else if (/Firefox\//.test(ua)) {
		browser = "Firefox";
	} else if (/Chrome\//.test(ua) && !/Chromium\//.test(ua)) {
		browser = "Chrome";
	} else if (/Safari\//.test(ua) && !/Chrome\//.test(ua)) {
		browser = "Safari";
	} else {
		browser = "Browser";
	}

	return `${browser} · ${os}`;
}

function RecentUsersTable(props: {
	isLoading: boolean;
	isError: boolean;
	rows: Array<DashboardSessionSummary>;
	onOpenSession: (sessionId: string) => void;
}) {
	if (props.isLoading) {
		return (
			<div className="px-6 py-4 text-sm text-muted-foreground">
				Loading…
			</div>
		);
	}
	if (props.isError) {
		return (
			<div className="px-6 py-4 text-sm text-muted-foreground">
				Failed to load.
			</div>
		);
	}
	if (props.rows.length === 0) {
		return (
			<div className="px-6 py-4 text-sm text-muted-foreground">
				No users in the last 24 hours.
			</div>
		);
	}
	return (
		<Table>
			<TableHeader>
				<TableRow>
					<TableHead>Time</TableHead>
					<TableHead>Email</TableHead>
					<TableHead>Location</TableHead>
					<TableHead>Device</TableHead>
				</TableRow>
			</TableHeader>
			<TableBody>
				{props.rows.map((s) => {
					const started = new Date(s.startedAt);
					const time = started.toLocaleTimeString([], {
						hour: "2-digit",
						minute: "2-digit",
					});
					const email = s.userEmail ?? `${s.userId.slice(0, 8)}…`;
					const location =
						[s.country, s.colo].filter(Boolean).join(" / ") || "-";
					const device = formatUserDevice(s.userAgent);
					return (
						<TableRow
							key={s.userId}
							className="cursor-pointer"
							onClick={() => props.onOpenSession(s.sessionId)}
							title={started.toLocaleString()}
						>
							<TableCell className="px-6">{time}</TableCell>
							<TableCell className="max-w-[220px] truncate">
								<div className="truncate font-medium">
									{email}
								</div>
								{s.userEmail ? null : (
									<div className="truncate text-xs text-muted-foreground">
										(email off)
									</div>
								)}
							</TableCell>
							<TableCell>{location}</TableCell>
							<TableCell
								className="max-w-[160px] truncate"
								title={s.userAgent ?? ""}
							>
								{device}
							</TableCell>
						</TableRow>
					);
				})}
			</TableBody>
		</Table>
	);
}

export function RecentUsersCard(props: {
	isLoading: boolean;
	isError: boolean;
	rows: Array<DashboardSessionSummary>;
	onOpenSession: (sessionId: string) => void;
}) {
	return (
		<Card>
			<CardHeader>
				<CardTitle>Recent users</CardTitle>
			</CardHeader>
			<CardContent className="max-h-[260px] overflow-auto p-0">
				<RecentUsersTable {...props} />
			</CardContent>
		</Card>
	);
}

function RecentSessionsBody(props: {
	isLoading: boolean;
	isError: boolean;
	sessions: Array<DashboardSessionSummary>;
	onOpenSession: (sessionId: string) => void;
}) {
	if (props.isLoading) {
		return <div className="text-muted-foreground">Loading…</div>;
	}
	if (props.isError) {
		return (
			<div className="text-muted-foreground">
				Failed to load replay sessions.
			</div>
		);
	}
	if (props.sessions.length === 0) {
		return (
			<div className="text-muted-foreground">
				No replay sessions in the last hour.
			</div>
		);
	}
	return (
		<div className="divide-y rounded-md border">
			{props.sessions.map((s) => (
				<button
					key={s.sessionId}
					type="button"
					className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left hover:bg-muted/20"
					onClick={() => props.onOpenSession(s.sessionId)}
				>
					<div className="min-w-0">
						<div className="truncate font-medium">
							{s.userEmail ?? s.userId}
						</div>
						<div className="truncate text-xs text-muted-foreground">
							{new Date(s.startedAt).toLocaleString()} ·{" "}
							{s.sessionId.slice(0, 8)}…
						</div>
					</div>
					<div className="flex items-center gap-2">
						{s.captureBlocked ? (
							<Badge variant="outline">blocked</Badge>
						) : null}
						{s.hasError ? (
							<Badge variant="destructive">error</Badge>
						) : null}
					</div>
				</button>
			))}
		</div>
	);
}

export function RecentReplaySessionsCard(props: {
	isLoading: boolean;
	isError: boolean;
	sessions: Array<DashboardSessionSummary>;
	onOpenSession: (sessionId: string) => void;
}) {
	return (
		<Card>
			<CardHeader>
				<CardTitle>Recent replay sessions</CardTitle>
				<CardDescription>
					A preview of up to 10 sessions from the last hour. Totals
					are in the Last hour card.
				</CardDescription>
			</CardHeader>
			<CardContent className="space-y-2 text-sm">
				<RecentSessionsBody {...props} />
			</CardContent>
		</Card>
	);
}
