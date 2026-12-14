import { z } from "zod";
import { healthQueryOptions } from "../../queries/healthQuery";
import {
	Link,
	createFileRoute,
	useNavigate,
	useRouter,
} from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { authClient, safeRedirectTarget } from "../../auth";
import { passwordSchema } from "../../../contracts/auth";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
	Field,
	FieldDescription,
	FieldGroup,
	FieldLabel,
	FieldSeparator,
	FieldError,
} from "@/components/ui/field";

const loginSearchSchema = z.object({
	redirect: z.string().optional().catch(undefined),
});

const Route = createFileRoute("/_public/login")({
	validateSearch: loginSearchSchema,
	component: LoginPage,
});

function describeAuthPolicy(args: {
	isError: boolean;
	isSuccess: boolean;
	selfSignUpEnabled: boolean;
}): string {
	if (args.isError) {
		return "Could not load sign-up policy. You can still sign in.";
	}
	if (args.isSuccess && args.selfSignUpEnabled) {
		return "Self-service sign-up is enabled in this environment.";
	}
	if (args.isSuccess) {
		return "Self-service sign-up is disabled. Accounts are created by admin bootstrap.";
	}
	return "Checking auth policy for this environment...";
}

function submitButtonLabel(
	isSubmitting: boolean,
	mode: "sign-in" | "sign-up"
): string {
	if (isSubmitting) {
		return "Working...";
	}
	return mode === "sign-in" ? "Sign in" : "Create account";
}

function SignedInNotice(props: {
	email: string;
	redirectTarget: string | null;
	onContinue: () => void;
	onGoHome: () => void;
	onSignOut: () => Promise<void>;
}) {
	return (
		<section className="space-y-4">
			<div className="space-y-1">
				<h1 className="text-2xl font-semibold tracking-tight">
					You are signed in
				</h1>
				<p className="text-sm text-muted-foreground">{props.email}</p>
			</div>
			<div className="flex flex-wrap items-center gap-3">
				{props.redirectTarget ? (
					<Button
						type="button"
						variant="outline"
						onClick={props.onContinue}
					>
						Continue
					</Button>
				) : null}
				<Button type="button" onClick={props.onGoHome}>
					Go home
				</Button>
				<Button
					type="button"
					variant="outline"
					onClick={props.onSignOut}
				>
					Sign out
				</Button>
			</div>
		</section>
	);
}

function LoginPage() {
	const navigate = useNavigate();
	const router = useRouter();
	const sessionQuery = authClient.useSession();
	const search = Route.useSearch();
	const redirectTarget = safeRedirectTarget(
		search.redirect,
		router.basepath,
		window.location.origin
	);

	const authPolicyQuery = useQuery({
		...healthQueryOptions,
		select: (data) => data.auth,
		retry: false,
	});
	const selfSignUpEnabled = authPolicyQuery.data?.selfSignUpEnabled === true;

	const [mode, setMode] = useState<"sign-in" | "sign-up">("sign-in");

	const [name, setName] = useState("");
	const [email, setEmail] = useState("");
	const [password, setPassword] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [isSubmitting, setIsSubmitting] = useState(false);

	const showSignUp = selfSignUpEnabled;

	const authPolicyMessage = describeAuthPolicy({
		isError: authPolicyQuery.isError,
		isSuccess: authPolicyQuery.isSuccess,
		selfSignUpEnabled,
	});

	if (sessionQuery.data?.user) {
		return (
			<SignedInNotice
				email={sessionQuery.data.user.email}
				redirectTarget={redirectTarget}
				onContinue={() => {
					if (redirectTarget) {
						router.history.push(redirectTarget);
					}
				}}
				onGoHome={() => {
					void navigate({ to: "/" });
				}}
				onSignOut={async () => {
					await authClient.signOut();
				}}
			/>
		);
	}

	async function handleEmailSubmit(e: React.FormEvent) {
		e.preventDefault();
		setError(null);
		setIsSubmitting(true);

		try {
			if (mode === "sign-up") {
				if (!showSignUp) {
					setError("Sign-up is not enabled in this environment.");
					return;
				}

				const { error: signUpError } = await authClient.signUp.email({
					email,
					password,
					name,
				});
				if (signUpError) {
					setError(signUpError.message ?? "Sign up failed");
					return;
				}
			} else {
				const { error: signInError } = await authClient.signIn.email({
					email,
					password,
				});
				if (signInError) {
					setError(signInError.message ?? "Sign in failed");
					return;
				}
			}

			if (redirectTarget) {
				router.history.push(redirectTarget);
			} else {
				await navigate({ to: "/" });
			}
		} catch (error: unknown) {
			setError(
				error instanceof Error
					? error.message
					: "Could not sign in. Try again."
			);
		} finally {
			setIsSubmitting(false);
		}
	}

	return (
		<section className="mx-auto w-full max-w-md">
			<FieldGroup className="rounded-xl border bg-card p-6">
				<div className="space-y-1 text-center">
					<h1 className="text-xl font-semibold tracking-tight">
						{mode === "sign-in" ? "Sign in" : "Create account"}
					</h1>
					<FieldDescription>{authPolicyMessage}</FieldDescription>
					{showSignUp ? (
						<FieldDescription>
							{mode === "sign-in" ? (
								<>
									No account?{" "}
									<button
										type="button"
										className="underline underline-offset-4"
										onClick={() => setMode("sign-up")}
									>
										Create one
									</button>
								</>
							) : (
								<>
									Already have an account?{" "}
									<button
										type="button"
										className="underline underline-offset-4"
										onClick={() => setMode("sign-in")}
									>
										Sign in
									</button>
								</>
							)}
						</FieldDescription>
					) : null}
				</div>

				<form className="space-y-4" onSubmit={handleEmailSubmit}>
					{mode === "sign-up" ? (
						<Field>
							<FieldLabel htmlFor="name">Name</FieldLabel>
							<Input
								id="name"
								autoComplete="name"
								value={name}
								onChange={(e) => setName(e.target.value)}
								required
							/>
						</Field>
					) : null}

					<Field>
						<FieldLabel htmlFor="email">Email</FieldLabel>
						<Input
							id="email"
							type="email"
							autoComplete="email"
							value={email}
							onChange={(e) => setEmail(e.target.value)}
							required
						/>
					</Field>

					<Field>
						<div className="flex items-center justify-between gap-3">
							<FieldLabel htmlFor="password">Password</FieldLabel>
							{mode === "sign-in" ? (
								<Link
									to="/reset-password"
									search={{ token: undefined }}
									className="text-sm underline underline-offset-4"
								>
									Forgot password?
								</Link>
							) : null}
						</div>
						<Input
							id="password"
							minLength={
								mode === "sign-up"
									? (passwordSchema.minLength ?? undefined)
									: undefined
							}
							maxLength={
								mode === "sign-up"
									? (passwordSchema.maxLength ?? undefined)
									: undefined
							}
							type="password"
							autoComplete={
								mode === "sign-up"
									? "new-password"
									: "current-password"
							}
							value={password}
							onChange={(e) => setPassword(e.target.value)}
							required
						/>
					</Field>

					{error ? <FieldError>{error}</FieldError> : null}

					<div className="flex items-center gap-3">
						<Button
							className="w-full"
							type="submit"
							disabled={isSubmitting || authPolicyQuery.isLoading}
						>
							{submitButtonLabel(isSubmitting, mode)}
						</Button>
					</div>
				</form>

				{authPolicyQuery.data?.googleSignInEnabled === true && (
					<>
						<FieldSeparator>Or</FieldSeparator>

						<Button
							type="button"
							variant="outline"
							disabled={isSubmitting}
							onClick={async () => {
								setError(null);
								setIsSubmitting(true);
								try {
									await authClient.signIn.social({
										provider: "google",
									});
								} catch (error_) {
									setError(
										error_ instanceof Error
											? error_.message
											: String(error_)
									);
								} finally {
									setIsSubmitting(false);
								}
							}}
						>
							Continue with Google
						</Button>
					</>
				)}
			</FieldGroup>
		</section>
	);
}

export { Route };
