import { normalizeAccountRole } from "../../../../features/auth/policy";
import { useDraftValue } from "@/react-app/hooks/useDraftValue";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";

import { authClient } from "../../../auth";
import { SignInLinkFeedback } from "../../../features/admin/SignInLinkFeedback";
import {
	signInLinkCopy,
	useSignInLink,
} from "../../../features/admin/useSignInLink";
import { UserDetailTabs } from "../../../features/admin/UserDetailTabs";
import type {
	AdminSession,
	AdminUser,
} from "../../../features/admin/UserDetailTabs";
import { Button } from "@/components/ui/button";

type UpdateUserPayload = {
	name?: string;
	email?: string;
};

const Route = createFileRoute("/ts_admin/users/$userId")({
	component: TsAdminUserDetailPage,
});

function useAdminUserDetailMutations(args: {
	userId: string;
	name: string;
	email: string;
	role: "admin" | "user";
	newPassword: string;
	confirmPassword: string;
	resetName: () => void;
	resetEmail: () => void;
	resetRole: () => void;
	clearPasswords: () => void;
}) {
	const queryClient = useQueryClient();
	const { userId } = args;

	const updateUserMutation = useMutation({
		mutationFn: async () => {
			const payload: UpdateUserPayload = {};
			if (args.name.trim()) {
				payload.name = args.name.trim();
			}
			if (args.email.trim()) {
				payload.email = args.email.trim().toLowerCase();
			}
			const { error } = await authClient.admin.updateUser({
				userId,
				data: payload,
			});
			if (error) {
				throw new Error(error.message ?? "Failed to update user");
			}
		},
		onSuccess: async () => {
			await queryClient.invalidateQueries({
				queryKey: ["ts_admin", "user", userId],
			});
			await queryClient.invalidateQueries({
				queryKey: ["ts_admin", "users"],
			});
			args.resetName();
			args.resetEmail();
		},
	});

	const setRoleMutation = useMutation({
		mutationFn: async () => {
			const { error } = await authClient.admin.setRole({
				userId,
				role: args.role,
			});
			if (error) {
				throw new Error(error.message ?? "Failed to set role");
			}
		},
		onSuccess: async () => {
			await queryClient.invalidateQueries({
				queryKey: ["ts_admin", "user", userId],
			});
			await queryClient.invalidateQueries({
				queryKey: ["ts_admin", "users"],
			});
			args.resetRole();
		},
	});

	const setPasswordMutation = useMutation({
		mutationFn: async () => {
			if (!args.newPassword) {
				throw new Error("Password is required");
			}
			if (args.newPassword !== args.confirmPassword) {
				throw new Error("Passwords do not match");
			}
			const { error } = await authClient.admin.setUserPassword({
				userId,
				newPassword: args.newPassword,
			});
			if (error) {
				throw new Error(error.message ?? "Failed to set password");
			}
		},
		onSuccess: () => {
			args.clearPasswords();
		},
	});

	const revokeSessionMutation = useMutation({
		mutationFn: async (input: { sessionToken: string }) => {
			const { error } = await authClient.admin.revokeUserSession({
				sessionToken: input.sessionToken,
			});
			if (error) {
				throw new Error(error.message ?? "Failed to revoke session");
			}
		},
		onSuccess: async () => {
			await queryClient.invalidateQueries({
				queryKey: ["ts_admin", "user", userId, "sessions"],
			});
		},
	});

	const revokeAllSessionsMutation = useMutation({
		mutationFn: async () => {
			const { error } = await authClient.admin.revokeUserSessions({
				userId,
			});
			if (error) {
				throw new Error(error.message ?? "Failed to revoke sessions");
			}
		},
		onSuccess: async () => {
			await queryClient.invalidateQueries({
				queryKey: ["ts_admin", "user", userId, "sessions"],
			});
		},
	});

	const impersonateMutation = useMutation({
		mutationFn: async () => {
			const { error } = await authClient.admin.impersonateUser({
				userId,
			});
			if (error) {
				throw new Error(error.message ?? "Failed to impersonate user");
			}
		},
		onSuccess: () => {
			// After impersonation, this route will likely 403 (not admin anymore).
			// Send the user somewhere safe; the Root banner can stop impersonation.
			window.location.assign("/app");
		},
	});

	return {
		updateUserMutation,
		setRoleMutation,
		setPasswordMutation,
		revokeSessionMutation,
		revokeAllSessionsMutation,
		impersonateMutation,
	};
}

function UserDetailHeader(props: {
	headerTitle: string;
	userId: string;
	userEmail: string | null;
	signInLinkBlocked: string | null;
	signInLinkPending: boolean;
	onSendSignInLink: (email: string) => void;
	onBack: () => void;
}) {
	return (
		<>
			<div className="flex flex-wrap items-start justify-between gap-3">
				<div className="space-y-1">
					<h1 className="text-2xl font-semibold tracking-tight">
						{props.headerTitle}
					</h1>
					<p className="text-sm text-muted-foreground">
						User ID: {props.userId}
					</p>
				</div>
				<div className="flex items-center gap-2">
					{props.userEmail ? (
						<Button
							type="button"
							variant="outline"
							disabled={
								props.signInLinkBlocked !== null ||
								props.signInLinkPending
							}
							onClick={() => {
								if (props.userEmail) {
									props.onSendSignInLink(props.userEmail);
								}
							}}
						>
							{props.signInLinkPending
								? "Sending…"
								: signInLinkCopy.action}
						</Button>
					) : null}
					<Button
						type="button"
						variant="outline"
						onClick={props.onBack}
					>
						Back
					</Button>
				</div>
			</div>
			{props.userEmail && props.signInLinkBlocked ? (
				<p className="text-sm text-muted-foreground">
					{props.signInLinkBlocked}
				</p>
			) : null}
		</>
	);
}

function UserDetailBody(props: {
	isLoading: boolean;
	isError: boolean;
	user: AdminUser | undefined;
	children: React.ReactNode;
}) {
	if (props.isLoading) {
		return <div className="text-sm text-muted-foreground">Loading…</div>;
	}
	if (props.isError) {
		return (
			<div className="text-sm text-destructive">Failed to load user.</div>
		);
	}
	if (!props.user) {
		return (
			<div className="text-sm text-muted-foreground">User not found.</div>
		);
	}
	return props.children;
}

function TsAdminUserDetailPage() {
	const navigate = useNavigate();
	const { userId } = Route.useParams();

	const userQuery = useQuery({
		queryKey: ["ts_admin", "user", userId],
		retry: false,
		queryFn: async (): Promise<AdminUser> => {
			const { data, error } = await authClient.admin.getUser({
				query: { id: userId },
			});
			if (error) {
				throw new Error(error.message ?? "Failed to load user");
			}
			if (!data) {
				throw new Error("User not found");
			}
			return data;
		},
	});

	const sessionsQuery = useQuery({
		queryKey: ["ts_admin", "user", userId, "sessions"],
		retry: false,
		queryFn: async (): Promise<{ sessions: Array<AdminSession> }> => {
			const { data, error } = await authClient.admin.listUserSessions({
				userId,
			});
			if (error) {
				throw new Error(error.message ?? "Failed to list sessions");
			}
			return data ?? { sessions: [] };
		},
	});

	const {
		value: name,
		setValue: setName,
		reset: resetName,
	} = useDraftValue(userQuery.data?.name ?? "", userId);
	const {
		value: email,
		setValue: setEmail,
		reset: resetEmail,
	} = useDraftValue(userQuery.data?.email ?? "", userId);
	const {
		value: role,
		setValue: setRole,
		reset: resetRole,
	} = useDraftValue<"admin" | "user">(
		normalizeAccountRole(userQuery.data?.role) === "admin"
			? "admin"
			: "user",
		userId
	);
	const [newPassword, setNewPassword] = useState("");
	const [confirmPassword, setConfirmPassword] = useState("");

	const mutations = useAdminUserDetailMutations({
		userId,
		name,
		email,
		role,
		newPassword,
		confirmPassword,
		resetName,
		resetEmail,
		resetRole,
		clearPasswords: () => {
			setNewPassword("");
			setConfirmPassword("");
		},
	});

	const signInLink = useSignInLink();

	const user = userQuery.data;
	const sessions = sessionsQuery.data?.sessions ?? [];
	const roleNorm = normalizeAccountRole(user?.role);
	const isBanned = Boolean(user?.banned);

	const headerTitle = user?.email ?? user?.id ?? userId;
	const userEmail = user?.email ?? null;
	const signInLinkBlocked = isBanned
		? signInLinkCopy.banned
		: signInLink.unavailableReason;

	const passwordError = useMemo(() => {
		if (newPassword && confirmPassword && newPassword !== confirmPassword) {
			return "Passwords do not match";
		}
		return null;
	}, [newPassword, confirmPassword]);

	return (
		<section className="space-y-4">
			<UserDetailHeader
				headerTitle={headerTitle}
				userId={userId}
				userEmail={userEmail}
				signInLinkBlocked={signInLinkBlocked}
				signInLinkPending={signInLink.send.isPending}
				onSendSignInLink={(targetEmail) =>
					signInLink.request({ userId, email: targetEmail })
				}
				onBack={() => {
					void navigate({ to: "/ts_admin/users" });
				}}
			/>
			<SignInLinkFeedback send={signInLink.send} />
			<UserDetailBody
				isLoading={userQuery.isLoading}
				isError={userQuery.isError}
				user={user}
			>
				{user ? (
					<UserDetailTabs
						user={user}
						roleNorm={roleNorm}
						isBanned={isBanned}
						name={name}
						setName={setName}
						email={email}
						setEmail={setEmail}
						isUpdatingUser={mutations.updateUserMutation.isPending}
						onUpdateUser={() =>
							mutations.updateUserMutation.mutate()
						}
						role={role}
						setRole={setRole}
						isSettingRole={mutations.setRoleMutation.isPending}
						onUpdateRole={() => mutations.setRoleMutation.mutate()}
						newPassword={newPassword}
						setNewPassword={setNewPassword}
						confirmPassword={confirmPassword}
						setConfirmPassword={setConfirmPassword}
						passwordError={passwordError}
						isSettingPassword={
							mutations.setPasswordMutation.isPending
						}
						onSetPassword={() =>
							mutations.setPasswordMutation.mutate()
						}
						sessions={sessions}
						sessionsLoading={sessionsQuery.isLoading}
						sessionsError={sessionsQuery.isError}
						isRevokingSession={
							mutations.revokeSessionMutation.isPending
						}
						isRevokingAllSessions={
							mutations.revokeAllSessionsMutation.isPending
						}
						onRevokeSession={(sessionToken) =>
							mutations.revokeSessionMutation.mutate({
								sessionToken,
							})
						}
						onRevokeAllSessions={() =>
							mutations.revokeAllSessionsMutation.mutate()
						}
						isImpersonating={
							mutations.impersonateMutation.isPending
						}
						onImpersonate={() =>
							mutations.impersonateMutation.mutate()
						}
					/>
				) : null}
			</UserDetailBody>
		</section>
	);
}

export { Route };
