import { adminAccountRoles } from "../features/auth/policy";
import { passwordSchema } from "../contracts/auth";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { makeCoreDb } from "../bindings/d1/core/db";
import {
	auth_account,
	auth_accountRelations,
	auth_session,
	auth_sessionRelations,
	auth_user,
	auth_userRelations,
	auth_verification,
} from "../bindings/d1/core/schema";
import { openAPI, haveIBeenPwned, admin, bearer } from "better-auth/plugins";
import { sendAuthEmail } from "./email/auth-email";
import type { EmailEnvironment } from "./email/send-email";
import { createAuthStorage } from "./auth-storage";
import { isSelfSignUpEnabled } from "./auth-signup-mode";
import type { ObservabilityContext } from "./observability/tracing";
import { requireSecret } from "./secrets";
import type { ResolvedSecrets } from "./secrets";

// Secrets arrive resolved to strings by the Worker entry (./secrets.ts).
type AuthEnv = Env &
	EmailEnvironment &
	ResolvedSecrets & {
		PRODUCT_NAME: string;
		AUTH_SIGNUP_MODE?: string;
	};

export function configuredGoogleProvider(
	env: Pick<AuthEnv, "GOOGLE_CLIENT_ID" | "GOOGLE_CLIENT_SECRET">
) {
	if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) {
		return undefined;
	}
	return {
		clientId: env.GOOGLE_CLIENT_ID,
		clientSecret: env.GOOGLE_CLIENT_SECRET,
	};
}

// Which email a password-reset request sends. The public
// /api/auth/request-password-reset handler always uses the default; only the
// admin sign-in-link route constructs an instance with "sign-in-link", so no
// request header or body can choose the administrator's wording.
type PasswordResetEmail = "reset-password" | "sign-in-link";
type AuthOptions = { readonly passwordResetEmail?: PasswordResetEmail };

function createAuth(
	env: AuthEnv,
	ctx?: ObservabilityContext,
	requestId?: string,
	options: AuthOptions = {}
) {
	const passwordResetEmail = options.passwordResetEmail ?? "reset-password";
	const selfSignUpEnabled = isSelfSignUpEnabled(env.AUTH_SIGNUP_MODE);
	const google = configuredGoogleProvider(env);

	return betterAuth({
		baseURL: env.APP_URL,
		secret: requireSecret(env, "BETTER_AUTH_SECRET"),
		advanced: {
			defaultCookieAttributes: {
				path: "/",
				sameSite: "lax",
			},
		},
		database: drizzleAdapter(makeCoreDb(env.CORE_DB), {
			provider: "sqlite",
			schema: {
				auth_user,
				auth_session,
				auth_account,
				auth_verification,
				auth_userRelations,
				auth_sessionRelations,
				auth_accountRelations,
				user: auth_user,
				session: auth_session,
				account: auth_account,
				verification: auth_verification,
			},
		}),
		secondaryStorage: createAuthStorage(env.CORE_DB),
		user: { modelName: "auth_user" },
		session: { modelName: "auth_session" },
		account: { modelName: "auth_account" },
		verification: { modelName: "auth_verification" },
		emailAndPassword: {
			enabled: true,
			minPasswordLength: passwordSchema.minLength ?? undefined,
			maxPasswordLength: passwordSchema.maxLength ?? undefined,
			disableSignUp: !selfSignUpEnabled,
			sendResetPassword: ({ user, url }) =>
				sendAuthEmail({
					env,
					ctx,
					requestId,
					type: passwordResetEmail,
					to: user.email,
					url,
				}),
		},
		socialProviders: google ? { google } : {},
		plugins: [
			admin({
				adminRoles: [...adminAccountRoles],
			}),
			bearer(),
			haveIBeenPwned({
				customPasswordCompromisedMessage:
					"Please choose a more secure password.",
			}),
			openAPI(),
		],
		emailVerification: {
			sendVerificationEmail: ({ user, url }) =>
				sendAuthEmail({
					env,
					ctx,
					requestId,
					type: "verify-email",
					to: user.email,
					url,
				}),
		},
	});
}

export { createAuth };
export type { AuthEnv };
