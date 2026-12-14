import { int, sqliteTable, text } from "drizzle-orm/sqlite-core";
import {
	authStorage,
	auth_account,
	auth_accountRelations,
	auth_session,
	auth_sessionRelations,
	auth_user,
	auth_userRelations,
	auth_verification,
} from "./better-auth";
import { invitations, memberships, organizations } from "./organizations";
// example:start
import { projects } from "./projects";
// example:end

export const coreUsers = sqliteTable("core_users", {
	id: int().primaryKey({ autoIncrement: true }),
	email: text().notNull().unique(),
});

export * from "./better-auth";
export * from "./organizations";
// example:start
export * from "./projects";
// example:end

export const coreSchema = {
	coreUsers,
	auth_user,
	auth_session,
	auth_account,
	auth_verification,
	auth_userRelations,
	auth_sessionRelations,
	auth_accountRelations,
	authStorage,
	organizations,
	memberships,
	invitations,
	// example:start
	projects,
	// example:end
};
