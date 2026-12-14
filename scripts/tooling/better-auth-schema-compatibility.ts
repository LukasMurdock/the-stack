import { getAuthTables } from "better-auth/db";
import { getTableColumns, getTableName } from "drizzle-orm";
import { getTableConfig } from "drizzle-orm/sqlite-core";
import type { SQLiteTable } from "drizzle-orm/sqlite-core";
import { z } from "zod";

const authSchemaColumnProjectionSchema = z.object({
	name: z.string(),
	type: z.string(),
	notNull: z.boolean(),
	hasDefault: z.boolean(),
	primaryKey: z.boolean(),
	unique: z.boolean(),
	requiresIndex: z.boolean().optional(),
	references: z
		.object({
			model: z.string(),
			column: z.string(),
			onDelete: z.string().optional(),
		})
		.optional(),
});

export const authSchemaProjectionSchema = z.object({
	models: z.record(
		z.string(),
		z.object({
			tableName: z.string(),
			columns: z.record(z.string(), authSchemaColumnProjectionSchema),
			indexes: z.array(
				z.object({
					columns: z.array(z.string()),
					unique: z.boolean(),
				})
			),
			foreignKeys: z.array(
				z.object({
					columns: z.array(z.string()),
					foreignTable: z.string(),
					foreignColumns: z.array(z.string()),
					onDelete: z.string().optional(),
				})
			),
		})
	),
});

type AuthSchemaColumnProjection = z.infer<
	typeof authSchemaColumnProjectionSchema
>;
export type AuthSchemaProjection = z.infer<typeof authSchemaProjectionSchema>;
type AuthSchemaColumns = AuthSchemaProjection["models"][string]["columns"];

type BetterAuthOptions = Parameters<typeof getAuthTables>[0];
type LiveSqliteTables = Record<string, SQLiteTable>;

function betterAuthColumnType(field: {
	type: unknown;
	bigint?: boolean | undefined;
}): string {
	if (field.type === "string" || field.type === "string[]") {
		return "text";
	}
	if (field.type === "boolean") {
		return "boolean";
	}
	if (field.type === "date") {
		return "timestamp";
	}
	if (field.type === "number" || field.type === "number[]") {
		return "integer";
	}
	return String(field.type);
}

function drizzleColumnType(column: {
	dataType: string;
	getSQLType: () => string;
}): string {
	if (column.dataType === "boolean") {
		return "boolean";
	}
	if (column.dataType === "date") {
		return "timestamp";
	}
	if (column.dataType === "number") {
		return "integer";
	}
	return column.getSQLType().toLowerCase();
}

export function betterAuthSchemaProjection(
	options: BetterAuthOptions
): AuthSchemaProjection {
	const models: AuthSchemaProjection["models"] = {};
	const tables = getAuthTables(options);
	const configuredModelNames = Object.fromEntries(
		Object.entries(tables).map(([logicalName, table]) => [
			logicalName,
			table.modelName,
		])
	);

	for (const table of Object.values(tables)) {
		const columns: AuthSchemaColumns = {
			id: {
				name: "id",
				type: "text",
				notNull: true,
				hasDefault: false,
				primaryKey: true,
				unique: false,
			},
		};

		for (const [fieldKey, field] of Object.entries(table.fields)) {
			const propertyName = field.fieldName ?? fieldKey;
			const column: AuthSchemaColumnProjection = {
				name: propertyName,
				type: betterAuthColumnType(field),
				notNull: field.required === true,
				hasDefault: field.defaultValue !== undefined,
				primaryKey: false,
				unique: field.unique === true,
				requiresIndex: field.index === true,
			};
			if (field.references) {
				column.references = {
					model:
						configuredModelNames[field.references.model] ??
						field.references.model,
					column: field.references.field,
					onDelete: field.references.onDelete,
				};
			}
			columns[propertyName] = column;
		}

		models[table.modelName] = {
			tableName: table.modelName,
			columns,
			indexes: [],
			foreignKeys: [],
		};
	}

	return { models };
}

export function drizzleAuthSchemaProjection(
	tables: LiveSqliteTables
): AuthSchemaProjection {
	const models: AuthSchemaProjection["models"] = {};

	for (const [modelName, table] of Object.entries(tables)) {
		const config = getTableConfig(table);
		const tableColumns = getTableColumns(table);
		const foreignKeys = config.foreignKeys.map((foreignKey) => {
			const reference = foreignKey.reference();
			return {
				columns: reference.columns.map((column) => column.name),
				foreignTable: getTableName(reference.foreignTable),
				foreignColumns: reference.foreignColumns.map(
					(column) => column.name
				),
				onDelete: foreignKey.onDelete,
			};
		});
		const columns = Object.fromEntries(
			Object.entries(tableColumns).map(([propertyName, column]) => {
				const reference = foreignKeys.find(
					(foreignKey) =>
						foreignKey.columns.length === 1 &&
						foreignKey.columns[0] === column.name
				);
				const projection: AuthSchemaColumnProjection = {
					name: column.name,
					type: drizzleColumnType(column),
					notNull: column.notNull,
					hasDefault: column.hasDefault,
					primaryKey: column.primary,
					unique: column.isUnique,
				};
				const foreignColumn = reference?.foreignColumns[0];
				if (reference && foreignColumn) {
					projection.references = {
						model: reference.foreignTable,
						column: foreignColumn,
						...(reference.onDelete !== undefined && {
							onDelete: reference.onDelete,
						}),
					};
				}
				return [propertyName, projection];
			})
		);
		const namedColumnSchema = z.object({ name: z.string() });
		const indexes = [
			...config.indexes.map((index) => ({
				columns: index.config.columns.map((column) => {
					const parsed = namedColumnSchema.safeParse(column);
					return parsed.success ? parsed.data.name : "<expression>";
				}),
				unique: index.config.unique,
			})),
			...config.uniqueConstraints.map((constraint) => ({
				columns: constraint.columns.map((column) => column.name),
				unique: true,
			})),
		];

		models[modelName] = {
			tableName: config.name,
			columns,
			indexes,
			foreignKeys,
		};
	}

	return { models };
}

function hasSingleColumnIndex(
	model: AuthSchemaProjection["models"][string],
	columnName: string,
	unique?: boolean
): boolean {
	return model.indexes.some(
		(index) =>
			index.columns.length === 1 &&
			index.columns[0] === columnName &&
			(unique === undefined || index.unique === unique)
	);
}

// Columns where Crit intentionally keeps a non-null/default or optional-nullability
// strengthening compatible with Better Auth writes.
const nullableStrengtheningAllowlist = new Set([
	"auth_user.createdAt",
	"auth_user.updatedAt",
	"auth_verification.createdAt",
	"auth_verification.updatedAt",
]);

function checkColumnReference(
	columnPath: string,
	candidateRef: NonNullable<AuthSchemaColumnProjection["references"]>,
	liveColumn: AuthSchemaColumnProjection,
	live: AuthSchemaProjection,
	failures: Array<string>
): void {
	const referencedModel = live.models[candidateRef.model];
	const referencedColumn = referencedModel?.columns[candidateRef.column];
	const onDeleteCompatible =
		candidateRef.onDelete === undefined
			? liveColumn.references?.onDelete === undefined ||
				liveColumn.references?.onDelete === "cascade"
			: liveColumn.references?.onDelete === candidateRef.onDelete;
	if (
		!liveColumn.references ||
		liveColumn.references.model !== referencedModel?.tableName ||
		liveColumn.references.column !== referencedColumn?.name ||
		!onDeleteCompatible
	) {
		failures.push(
			`${columnPath} must reference ${candidateRef.model}.${candidateRef.column} ON DELETE ${candidateRef.onDelete ?? "no action"}.`
		);
	}
}

function checkColumnCompatibility(
	columnPath: string,
	candidateColumn: AuthSchemaColumnProjection,
	liveModel: AuthSchemaProjection["models"][string],
	live: AuthSchemaProjection,
	propertyName: string,
	failures: Array<string>
): void {
	const liveColumn = liveModel.columns[propertyName];
	if (!liveColumn) {
		failures.push(`${columnPath} is missing from Drizzle schema.`);
		return;
	}
	if (candidateColumn.type !== liveColumn.type) {
		failures.push(
			`${columnPath} must use ${candidateColumn.type}; found ${liveColumn.type}.`
		);
	}
	if (candidateColumn.notNull && !liveColumn.notNull) {
		failures.push(`${columnPath} must be NOT NULL.`);
	}
	if (
		!candidateColumn.notNull &&
		liveColumn.notNull &&
		!(
			nullableStrengtheningAllowlist.has(columnPath) &&
			liveColumn.hasDefault
		)
	) {
		failures.push(`${columnPath} must remain nullable.`);
	}
	if (candidateColumn.primaryKey && !liveColumn.primaryKey) {
		failures.push(`${columnPath} must be the primary key.`);
	}
	if (
		candidateColumn.unique &&
		!liveColumn.unique &&
		!hasSingleColumnIndex(liveModel, liveColumn.name, true)
	) {
		failures.push(
			`${columnPath} requires uniqueness on [${liveColumn.name}].`
		);
	}
	if (
		candidateColumn.requiresIndex &&
		!hasSingleColumnIndex(liveModel, liveColumn.name)
	) {
		failures.push(
			`${columnPath} requires an index on [${liveColumn.name}].`
		);
	}
	if (candidateColumn.references) {
		checkColumnReference(
			columnPath,
			candidateColumn.references,
			liveColumn,
			live,
			failures
		);
	}
}

export function assertBetterAuthSchemaCompatible(
	candidate: AuthSchemaProjection,
	live: AuthSchemaProjection
): void {
	const failures: Array<string> = [];

	for (const [modelName, candidateModel] of Object.entries(
		candidate.models
	)) {
		const liveModel = live.models[modelName];
		if (!liveModel) {
			failures.push(`${modelName} has no Drizzle auth table.`);
			continue;
		}

		for (const [propertyName, candidateColumn] of Object.entries(
			candidateModel.columns
		)) {
			checkColumnCompatibility(
				`${modelName}.${propertyName}`,
				candidateColumn,
				liveModel,
				live,
				propertyName,
				failures
			);
		}

		for (const [propertyName, liveColumn] of Object.entries(
			liveModel.columns
		)) {
			if (
				!candidateModel.columns[propertyName] &&
				liveColumn.notNull &&
				!liveColumn.hasDefault
			) {
				failures.push(
					`${modelName}.${propertyName} is app-owned but is NOT NULL without a default.`
				);
			}
		}
	}

	if (failures.length > 0) {
		throw new Error(
			`Better Auth options are incompatible with src/bindings/d1/core/schema/better-auth.ts:\n- ${failures.join("\n- ")}`
		);
	}
}
