import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

// Catches migrations that pass on an empty database but break D1 with real
// data or break an older Worker during rolling deploy:
//
// - `PRAGMA foreign_keys=OFF` does nothing on D1: foreign keys are always on.
// - Dropping a table other tables reference fails on D1 once those rows
//   exist, or deletes them where they cascade. Rebuilds do this.
// - A rebuild's copy that selects a column the old table doesn't have. When
//   the name is double-quoted, SQLite (and D1) read it as a string instead
//   of failing, so every row silently gets the column's name as its value.
// - `contract`: DROP TABLE, DROP COLUMN, RENAME COLUMN, RENAME TABLE, or
//   ALTER TABLE ... ADD NOT NULL without DEFAULT breaks an older Worker
//   still serving traffic while migrations run ahead of deployment.
//
// A new migration that must do one of these on purpose says so on its own
// line: `-- migration-guard: allow <rule> (<why>)`. Applied migrations can't
// change, so their exceptions are passed in `allow`, by migration name.

export type Migration = { name: string; sql: string };
export type Rule =
	| "foreign-keys-off"
	| "drop-referenced"
	| "copy-missing-column"
	| "contract";

const name = (quoted: string) => quoted.replaceAll(/^[`"[]|[`"\]]$/g, "");

export function sha256Sql(sql: string): string {
	return createHash("sha256").update(sql).digest("hex");
}

export function migrationChecksumProblems(
	migrations: ReadonlyArray<Migration>,
	recorded: Readonly<Record<string, string>>
): Array<string> {
	const actual = new Map(migrations.map((m) => [m.name, sha256Sql(m.sql)]));
	const problems: Array<string> = [];
	for (const [migrationName, expectedHash] of Object.entries(recorded)) {
		const got = actual.get(migrationName);
		if (!got) {
			problems.push(
				`${migrationName}: recorded applied migration was deleted or renamed.`
			);
		} else if (got !== expectedHash) {
			problems.push(
				`${migrationName}: applied migration was modified (expected sha256 ${expectedHash.slice(0, 12)}, got ${got.slice(0, 12)}). Write a new migration instead.`
			);
		}
	}
	return problems;
}

type Flagger = (rule: Rule, problem: string) => void;

function findRebuiltTables(sql: string): Set<string> {
	const rebuiltTables = new Set<string>();
	for (const [, rebuilt] of sql.matchAll(
		/ALTER\s+TABLE\s+[`"[]?__new_(\w+)[`"\]]?\s+RENAME\s+TO\s+[`"[]?(\w+)[`"\]]?/gi
	)) {
		if (rebuilt) {
			rebuiltTables.add(rebuilt);
		}
	}
	return rebuiltTables;
}

function checkDropTables(
	db: DatabaseSync,
	trimmed: string,
	rebuiltTables: ReadonlySet<string>,
	flag: Flagger
): void {
	for (const [, quoted] of trimmed.matchAll(
		/DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?([`"[]?\w+[`"\]]?)/gi
	)) {
		if (!quoted) {
			continue;
		}
		const table = name(quoted);
		const referencing = referencedBy(db, table);
		if (referencing.length) {
			flag(
				"drop-referenced",
				`drops ${table}, which ${referencing.join(", ")} reference${referencing.length === 1 ? "s" : ""}: on D1 the drop fails once those rows exist, or deletes them where they cascade. Add columns in place with ALTER TABLE … ADD instead of rebuilding the table.`
			);
		}
		if (!rebuiltTables.has(table)) {
			flag(
				"contract",
				`drops table ${table}; dropping a table breaks older Workers during rolling deploy. Annotate with \`-- migration-guard: allow contract (<why>)\` after verifying no live code reads it.`
			);
		}
	}
}

function checkAlterStatements(trimmed: string, flag: Flagger): void {
	for (const [, tableQuoted, colQuoted] of trimmed.matchAll(
		/ALTER\s+TABLE\s+([`"[]?\w+[`"\]]?)\s+DROP\s+(?:COLUMN\s+)?([`"[]?\w+[`"\]]?)/gi
	)) {
		if (!tableQuoted || !colQuoted) {
			continue;
		}
		flag(
			"contract",
			`drops column ${name(tableQuoted)}.${name(colQuoted)}; dropping a column breaks older Workers during rolling deploy. Annotate with \`-- migration-guard: allow contract (<why>)\` once no live code selects it.`
		);
	}
	for (const [, tableQuoted, colQuoted] of trimmed.matchAll(
		/ALTER\s+TABLE\s+([`"[]?\w+[`"\]]?)\s+RENAME\s+COLUMN\s+([`"[]?\w+[`"\]]?)/gi
	)) {
		if (!tableQuoted || !colQuoted) {
			continue;
		}
		flag(
			"contract",
			`renames column ${name(tableQuoted)}.${name(colQuoted)}; renaming breaks older Workers during rolling deploy. Expand with a new column instead, or annotate \`-- migration-guard: allow contract (<why>)\`.`
		);
	}
	for (const [, tableQuoted] of trimmed.matchAll(
		/ALTER\s+TABLE\s+([`"[]?\w+[`"\]]?)\s+RENAME\s+TO\s+([`"[]?\w+[`"\]]?)/gi
	)) {
		if (!tableQuoted) {
			continue;
		}
		const sourceTable = name(tableQuoted);
		if (!sourceTable.startsWith("__new_")) {
			flag(
				"contract",
				`renames table ${sourceTable}; renaming breaks older Workers during rolling deploy. Annotate \`-- migration-guard: allow contract (<why>)\` if intentional.`
			);
		}
	}
	for (const [, tableQuoted, colQuoted, rest] of trimmed.matchAll(
		/ALTER\s+TABLE\s+([`"[]?\w+[`"\]]?)\s+ADD\s+(?:COLUMN\s+)?([`"[]?\w+[`"\]]?)([^;]*)/gi
	)) {
		if (!tableQuoted || !colQuoted || rest === undefined) {
			continue;
		}
		if (/\bNOT\s+NULL\b/i.test(rest) && !/\bDEFAULT\b/i.test(rest)) {
			flag(
				"contract",
				`adds NOT NULL column ${name(tableQuoted)}.${name(colQuoted)} without a DEFAULT; this fails on populated tables and breaks older Workers inserting rows. Add a DEFAULT or nullable column, or annotate \`-- migration-guard: allow contract (<why>)\`.`
			);
		}
	}
}

function checkRebuildCopies(
	db: DatabaseSync,
	step: string,
	flag: Flagger
): void {
	for (const [, , selected, quoted] of step.matchAll(
		/INSERT\s+INTO\s+[`"]?__new_\w+[`"]?\s*\(([^)]*)\)\s*SELECT\s+([\s\S]+?)\s+FROM\s+([`"[]?\w+[`"\]]?)/gi
	)) {
		if (!selected || !quoted) {
			continue;
		}
		const source = name(quoted);
		const have = new Set(columns(db, source));
		// Literals (NULL, 'text', numbers) and expressions aren't columns.
		const missing = selected
			.split(",")
			.map((column) => column.trim())
			.filter((column) => /^([`"[]\w+[`"\]]|[A-Za-z_]\w*)$/.test(column))
			.filter((column) => column.toUpperCase() !== "NULL")
			.map(name)
			.filter((column) => !have.has(column));
		if (missing.length) {
			flag(
				"copy-missing-column",
				`copies ${missing.join(", ")} from ${source}, which doesn't have ${missing.length === 1 ? "it" : "them"} yet (drizzle-kit's rebuild): double-quoted, SQLite copies the name itself as text into every row. Copy only the old table's columns, or add the column in place.`
			);
		}
	}
}

export function migrationProblems(
	migrations: Array<Migration>,
	allow: Record<string, Array<Rule>> = {}
): Array<string> {
	const db = new DatabaseSync(":memory:", {
		enableDoubleQuotedStringLiterals: true,
	});
	db.exec("PRAGMA foreign_keys = ON");
	const problems: Array<string> = [];
	try {
		for (const migration of migrations) {
			const allowed = (rule: Rule) =>
				allow[migration.name]?.includes(rule) ||
				new RegExp(
					`^--\\s*migration-guard:\\s*allow\\s+${rule}\\b`,
					"m"
				).test(migration.sql);
			const flag: Flagger = (rule, problem) => {
				if (!allowed(rule)) {
					problems.push(`${migration.name}: ${problem}`);
				}
			};
			if (
				/PRAGMA\s+foreign_keys\s*=\s*(OFF|0|false)/i.test(migration.sql)
			) {
				flag(
					"foreign-keys-off",
					"PRAGMA foreign_keys=OFF does nothing on D1 (foreign keys are always on). Add columns in place with ALTER TABLE … ADD, or use PRAGMA defer_foreign_keys = on."
				);
			}
			// Tables rebuilt in place via __new_<table> -> <table> in this migration.
			const rebuiltTables = findRebuiltTables(migration.sql);

			for (const step of migration.sql.split(
				"--> statement-breakpoint"
			)) {
				const trimmed = step.replaceAll(/--[^\n]*/g, "").trim();
				checkDropTables(db, trimmed, rebuiltTables, flag);
				checkAlterStatements(trimmed, flag);
				checkRebuildCopies(db, step, flag);
				try {
					db.exec(step);
				} catch (error) {
					problems.push(
						`${migration.name}: fails on SQLite: ${error instanceof Error ? error.message : String(error)}`
					);
					return problems;
				}
			}
		}
		return problems;
	} finally {
		db.close();
	}
}

function columns(db: DatabaseSync, table: string) {
	return db
		.prepare("SELECT name FROM pragma_table_info(?)")
		.all(table)
		.map((row) => String(row.name));
}

// Other tables with a foreign key to `table`.
function referencedBy(db: DatabaseSync, table: string) {
	const tables = db
		.prepare(
			"SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'"
		)
		.all()
		.map((row) => String(row.name));
	return tables.filter(
		(other) =>
			other !== table &&
			db
				.prepare(
					'SELECT 1 FROM pragma_foreign_key_list(?) WHERE "table" = ?'
				)
				.get(other, table) !== undefined
	);
}
