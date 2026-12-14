import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { formatAdminDate } from "./formatAdminDate";
import type { AdminDateValue } from "./formatAdminDate";

export type AdminUser = {
	id: string;
	email?: string | null;
	name?: string | null;
	role?: string | null;
	banned?: boolean | null;
	banReason?: string | null;
	banExpires?: AdminDateValue;
	emailVerified?: boolean | null;
	createdAt?: AdminDateValue;
	updatedAt?: AdminDateValue;
};

export type AdminSession = {
	id: string;
	token?: string;
	createdAt?: AdminDateValue;
	updatedAt?: AdminDateValue;
	expiresAt?: AdminDateValue;
	ipAddress?: string | null;
	userAgent?: string | null;
};

function currentRoleLabel(
	roleNorm: "admin" | "user" | "other",
	rawRole: string | null | undefined
): string {
	if (roleNorm === "admin") {
		return "admin";
	}
	if (roleNorm === "user") {
		return "user";
	}
	return rawRole ?? "-";
}

function SessionsList(props: {
	isLoading: boolean;
	isError: boolean;
	sessions: Array<AdminSession>;
	isRevokingSession: boolean;
	onRevokeSession: (sessionToken: string) => void;
}) {
	if (props.isLoading) {
		return <div className="text-sm text-muted-foreground">Loading…</div>;
	}
	if (props.isError) {
		return (
			<div className="text-sm text-destructive">
				Failed to load sessions.
			</div>
		);
	}
	if (props.sessions.length === 0) {
		return (
			<div className="text-sm text-muted-foreground">No sessions.</div>
		);
	}
	return (
		<Table>
			<TableHeader>
				<TableRow>
					<TableHead>Created</TableHead>
					<TableHead>Expires</TableHead>
					<TableHead>IP</TableHead>
					<TableHead>User agent</TableHead>
					<TableHead className="text-right">Actions</TableHead>
				</TableRow>
			</TableHeader>
			<TableBody>
				{props.sessions.map((s) => (
					<TableRow key={s.id}>
						<TableCell className="whitespace-nowrap">
							{formatAdminDate(s.createdAt)}
						</TableCell>
						<TableCell className="whitespace-nowrap">
							{formatAdminDate(s.expiresAt)}
						</TableCell>
						<TableCell className="whitespace-nowrap">
							{s.ipAddress ?? "-"}
						</TableCell>
						<TableCell
							className="max-w-[320px] truncate"
							title={s.userAgent ?? ""}
						>
							{s.userAgent ?? "-"}
						</TableCell>
						<TableCell className="text-right">
							<Button
								type="button"
								variant="outline"
								disabled={props.isRevokingSession || !s.token}
								onClick={() => {
									if (!s.token) {
										return;
									}
									props.onRevokeSession(s.token);
								}}
							>
								Revoke
							</Button>
						</TableCell>
					</TableRow>
				))}
			</TableBody>
		</Table>
	);
}

export function UserDetailTabs(props: {
	user: AdminUser;
	roleNorm: "admin" | "user" | "other";
	isBanned: boolean;
	name: string;
	setName: (value: string) => void;
	email: string;
	setEmail: (value: string) => void;
	isUpdatingUser: boolean;
	onUpdateUser: () => void;
	role: "admin" | "user";
	setRole: (value: "admin" | "user") => void;
	isSettingRole: boolean;
	onUpdateRole: () => void;
	newPassword: string;
	setNewPassword: (value: string) => void;
	confirmPassword: string;
	setConfirmPassword: (value: string) => void;
	passwordError: string | null;
	isSettingPassword: boolean;
	onSetPassword: () => void;
	sessions: Array<AdminSession>;
	sessionsLoading: boolean;
	sessionsError: boolean;
	isRevokingSession: boolean;
	isRevokingAllSessions: boolean;
	onRevokeSession: (sessionToken: string) => void;
	onRevokeAllSessions: () => void;
	isImpersonating: boolean;
	onImpersonate: () => void;
}) {
	const { user } = props;
	return (
		<Tabs defaultValue="profile">
			<TabsList className="max-w-full justify-start overflow-x-auto">
				<TabsTrigger value="profile">Profile</TabsTrigger>
				<TabsTrigger value="access">Access</TabsTrigger>
				<TabsTrigger value="security">Security</TabsTrigger>
				<TabsTrigger value="sessions">Sessions</TabsTrigger>
				<TabsTrigger value="impersonate">Impersonate</TabsTrigger>
			</TabsList>

			<TabsContent value="profile" className="mt-4">
				<Card>
					<CardHeader>
						<CardTitle>Profile</CardTitle>
					</CardHeader>
					<CardContent className="space-y-4">
						<div className="grid gap-3 md:grid-cols-2">
							<div>
								<div className="text-sm font-medium">Name</div>
								<Input
									disabled={props.isUpdatingUser}
									value={props.name}
									onChange={(e) =>
										props.setName(e.target.value)
									}
								/>
							</div>
							<div>
								<div className="text-sm font-medium">Email</div>
								<Input
									disabled={props.isUpdatingUser}
									value={props.email}
									onChange={(e) =>
										props.setEmail(e.target.value)
									}
								/>
							</div>
						</div>

						<div className="flex flex-wrap items-center justify-between gap-3 rounded-md border bg-muted/20 p-3 text-sm">
							<div className="text-muted-foreground">
								Created: {formatAdminDate(user.createdAt)} ·
								Updated: {formatAdminDate(user.updatedAt)}
							</div>
							<div className="flex items-center gap-2">
								{user.emailVerified ? (
									<Badge>verified</Badge>
								) : (
									<Badge variant="secondary">
										unverified
									</Badge>
								)}
							</div>
						</div>

						<Button
							type="button"
							onClick={props.onUpdateUser}
							disabled={props.isUpdatingUser}
						>
							{props.isUpdatingUser ? "Saving…" : "Save changes"}
						</Button>
					</CardContent>
				</Card>
			</TabsContent>

			<TabsContent value="access" className="mt-4">
				<Card>
					<CardHeader>
						<CardTitle>Access</CardTitle>
					</CardHeader>
					<CardContent className="space-y-4">
						<div className="grid gap-3 md:grid-cols-2">
							<div>
								<div className="text-sm font-medium">Role</div>
								<Select
									disabled={props.isSettingRole}
									value={props.role}
									onValueChange={(v) =>
										props.setRole(
											v === "admin" ? "admin" : "user"
										)
									}
								>
									<SelectTrigger className="w-full">
										<SelectValue placeholder="Select role" />
									</SelectTrigger>
									<SelectContent>
										<SelectItem value="user">
											user
										</SelectItem>
										<SelectItem value="admin">
											admin
										</SelectItem>
									</SelectContent>
								</Select>
								<div className="mt-1 text-xs text-muted-foreground">
									Current:{" "}
									{currentRoleLabel(
										props.roleNorm,
										user.role
									)}
								</div>
							</div>
							<div>
								<div className="text-sm font-medium">
									Status
								</div>
								<div className="mt-2 flex flex-wrap items-center gap-2">
									{props.isBanned ? (
										<Badge variant="destructive">
											banned
										</Badge>
									) : (
										<Badge variant="outline">active</Badge>
									)}
									{user.banReason ? (
										<span
											className="text-xs text-muted-foreground"
											title={user.banReason}
										>
											reason: {user.banReason}
										</span>
									) : null}
								</div>
							</div>
						</div>

						<div className="flex flex-wrap items-center gap-2">
							<Button
								type="button"
								variant="outline"
								onClick={props.onUpdateRole}
								disabled={props.isSettingRole}
							>
								{props.isSettingRole
									? "Updating…"
									: "Update role"}
							</Button>
						</div>
					</CardContent>
				</Card>
			</TabsContent>

			<TabsContent value="security" className="mt-4">
				<Card>
					<CardHeader>
						<CardTitle>Set Password</CardTitle>
					</CardHeader>
					<CardContent className="space-y-4">
						<div className="grid gap-3 md:grid-cols-2">
							<div>
								<div className="text-sm font-medium">
									New password
								</div>
								<Input
									type="password"
									value={props.newPassword}
									onChange={(e) =>
										props.setNewPassword(e.target.value)
									}
								/>
							</div>
							<div>
								<div className="text-sm font-medium">
									Confirm password
								</div>
								<Input
									type="password"
									value={props.confirmPassword}
									onChange={(e) =>
										props.setConfirmPassword(e.target.value)
									}
								/>
							</div>
						</div>

						{props.passwordError ? (
							<div className="text-sm text-destructive">
								{props.passwordError}
							</div>
						) : null}

						<Button
							type="button"
							variant="destructive"
							onClick={props.onSetPassword}
							disabled={
								props.isSettingPassword ||
								Boolean(props.passwordError) ||
								!props.newPassword
							}
						>
							{props.isSettingPassword
								? "Updating…"
								: "Set password"}
						</Button>
					</CardContent>
				</Card>
			</TabsContent>

			<TabsContent value="sessions" className="mt-4">
				<Card>
					<CardHeader>
						<CardTitle>Sessions</CardTitle>
					</CardHeader>
					<CardContent className="space-y-3">
						<div className="flex flex-wrap items-center justify-between gap-2">
							<div className="text-sm text-muted-foreground">
								{props.sessions.length} session(s)
							</div>
							<Button
								type="button"
								variant="outline"
								onClick={props.onRevokeAllSessions}
								disabled={props.isRevokingAllSessions}
							>
								{props.isRevokingAllSessions
									? "Revoking…"
									: "Revoke all"}
							</Button>
						</div>

						<SessionsList
							isLoading={props.sessionsLoading}
							isError={props.sessionsError}
							sessions={props.sessions}
							isRevokingSession={props.isRevokingSession}
							onRevokeSession={props.onRevokeSession}
						/>
					</CardContent>
				</Card>
			</TabsContent>

			<TabsContent value="impersonate" className="mt-4">
				<Card>
					<CardHeader>
						<CardTitle>Impersonate</CardTitle>
					</CardHeader>
					<CardContent className="space-y-3">
						<div className="rounded-md border bg-muted/20 p-3 text-sm">
							<div className="font-medium">Warning</div>
							<div className="mt-1 text-muted-foreground">
								Impersonating switches your cookies to the
								target user. You will lose admin access until
								you stop impersonating.
							</div>
						</div>
						<Button
							type="button"
							variant="destructive"
							onClick={props.onImpersonate}
							disabled={props.isImpersonating}
						>
							{props.isImpersonating
								? "Starting…"
								: "Impersonate user"}
						</Button>
					</CardContent>
				</Card>
			</TabsContent>
		</Tabs>
	);
}
