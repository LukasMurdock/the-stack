import assert from "node:assert/strict";
import Database from "better-sqlite3";

export type SqlValue = string | number | bigint | Uint8Array | null | undefined;
export type SqlRow = Record<string, SqlValue>;

// SQLite's own LIKE on a separate connection, so the override below can
// delegate to it after applying D1's pattern limit.
const likes = new Database(":memory:");
const like = likes.prepare("SELECT ? LIKE ?").pluck();
const likeEscape = likes.prepare("SELECT ? LIKE ? ESCAPE ?").pluck();
function d1Like(...[pattern, value, escape]: Array<SqlValue>) {
	if (
		pattern !== null &&
		pattern !== undefined &&
		!ArrayBuffer.isView(pattern) &&
		Buffer.byteLength(String(pattern)) > 50
	) {
		throw new Error("LIKE or GLOB pattern too complex");
	}
	return escape === undefined
		? like.get(value, pattern)
		: likeEscape.get(value, pattern, escape);
}

// Implements the D1 API over one SQLite connection, including atomic batches
// and D1's 50-byte LIKE pattern limit.
export function createSqliteD1(sqlite: Database.Database): D1Database {
	sqlite.function("like", { deterministic: true, varargs: true }, d1Like);
	const nativeStatements = new WeakMap<D1PreparedStatement, Statement>();
	class Statement implements D1PreparedStatement {
		constructor(
			readonly sql: string,
			readonly values: Array<unknown> = []
		) {
			nativeStatements.set(this, this);
		}
		bind(...values: Array<unknown>): Statement {
			assert.ok(values.length <= 100, "D1 parameter limit exceeded");
			return new Statement(this.sql, values);
		}
		first<T = unknown>(column: string): Promise<T | null>;
		first<T = SqlRow>(): Promise<T | null>;
		async first<T>(column?: string): Promise<T | null> {
			const row = sqlite
				.prepare<Array<unknown>, SqlRow>(this.sql)
				.get(...this.values);
			if (!row) {
				return null;
			}
			const value = column ? row[column] : row;
			// SAFETY: like D1's generic first(), T is the caller's SQL result contract; SQLite supplies the selected row or column and missing rows become null.
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Implements D1PreparedStatement generic row/column return contract.
			return value as T | null;
		}
		execute<T>(): D1Result<T> {
			const prepared = sqlite.prepare(this.sql);
			const rows: Array<unknown> = prepared.reader
				? prepared.all(...this.values)
				: [];
			const write = prepared.reader
				? undefined
				: prepared.run(...this.values);
			return {
				success: true,
				// SAFETY: D1's generic row type is supplied by the SQL caller; this adapter returns exactly SQLite's rows without transforming their fields.
				// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Implements D1PreparedStatement generic row array return contract.
				results: rows as Array<T>,
				meta: {
					duration: 0,
					size_after: 0,
					rows_read: rows.length,
					rows_written: write?.changes ?? 0,
					last_row_id: Number(write?.lastInsertRowid ?? 0),
					changed_db: Boolean(write?.changes),
					changes: write?.changes ?? 0,
				},
			};
		}
		async run<T = SqlRow>(): Promise<D1Result<T>> {
			return this.execute<T>();
		}
		async all<T = SqlRow>(): Promise<D1Result<T>> {
			return this.execute<T>();
		}
		raw<T = Array<unknown>>(options: {
			columnNames: true;
		}): Promise<[Array<string>, ...Array<T>]>;
		raw<T = Array<unknown>>(options?: {
			columnNames?: false;
		}): Promise<Array<T>>;
		async raw<T>(options?: {
			columnNames?: boolean;
		}): Promise<Array<T> | [Array<string>, ...Array<T>]> {
			const prepared = sqlite.prepare(this.sql);
			// SAFETY: raw() returns SQLite's positional row arrays; T describes the tuple selected by the caller's SQL, just as in D1's raw API.
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Implements D1PreparedStatement generic raw() tuple return contract.
			const rows = prepared.raw().all(...this.values) as Array<T>;
			return options?.columnNames
				? [prepared.columns().map((column) => column.name), ...rows]
				: rows;
		}
	}
	const db: D1Database = {
		prepare: (sql) => new Statement(sql),
		async batch<T>(
			statements: Array<D1PreparedStatement>
		): Promise<Array<D1Result<T>>> {
			return sqlite.transaction(() =>
				statements.map((statement) => {
					const native = nativeStatements.get(statement);
					assert.ok(
						native,
						"Batch requires native statements from this database"
					);
					return native.execute<T>();
				})
			)();
		},
		async exec(sql) {
			sqlite.exec(sql);
			return { count: 1, duration: 0 };
		},
		withSession() {
			return {
				prepare: (sql) => db.prepare(sql),
				batch: <T>(statements: Array<D1PreparedStatement>) =>
					db.batch<T>(statements),
				getBookmark: () => null,
			};
		},
		async dump() {
			return Uint8Array.from(sqlite.serialize()).buffer;
		},
	};
	return db;
}

export function readSqlRow(sqlite: Database.Database, sql: string): SqlRow {
	const row = sqlite.prepare<[], SqlRow>(sql).get();
	assert.ok(row !== undefined, "Expected one SQL result row");
	return row;
}
