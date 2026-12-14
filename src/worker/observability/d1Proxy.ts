import { z } from "zod";
import { normalizeSqlPattern } from "./sqlShape";

type D1Span = {
	kind: "d1.query" | "d1.error";
	db: "CORE_DB" | "TURRET_DB";
	ts: number;
	durationMs: number;
	// oxlint-disable-next-line anti-slop/no-shape-in-symbol-names -- external D1Span / turret_request_spans contract property
	sqlShape: string;
	rowsRead?: number;
	rowsWritten?: number;
	errorMessage?: string;
};

type D1SpanCollector = { push(span: D1Span): void };
type QueryResult = { meta?: { rows_read?: number; rows_written?: number } };

function getD1ErrorMessage(cause: unknown): string {
	if (!(cause instanceof Error)) {
		const parsed = z.string().safeParse(cause);
		return parsed.success ? parsed.data : "Unknown D1 error";
	}
	const nestedCause = cause.cause;
	const causeMessage =
		nestedCause instanceof Error ? nestedCause.message : undefined;
	return causeMessage && causeMessage !== cause.message
		? `${cause.message}\n${causeMessage}`
		: cause.message;
}

function wrapD1Database(args: {
	db: globalThis.D1Database;
	dbName: D1Span["db"];
	collector: D1SpanCollector;
}): globalThis.D1Database {
	// Native batch APIs must receive native statements, never our wrappers.
	const statements = new WeakMap<
		D1PreparedStatement,
		{ native: D1PreparedStatement; sqlPattern: string }
	>();

	function record(
		sqlPattern: string,
		startedAt: number,
		result?: QueryResult,
		cause?: unknown
	): void {
		args.collector.push({
			kind: cause === undefined ? "d1.query" : "d1.error",
			db: args.dbName,
			ts: startedAt,
			durationMs: Math.max(0, Date.now() - startedAt),
			// oxlint-disable-next-line anti-slop/no-shape-in-symbol-names -- external D1Span / turret_request_spans contract property
			sqlShape: sqlPattern,
			rowsRead: result?.meta?.rows_read,
			rowsWritten: result?.meta?.rows_written,
			errorMessage:
				cause === undefined ? undefined : getD1ErrorMessage(cause),
		});
	}

	class WrappedStatement implements D1PreparedStatement {
		constructor(
			readonly native: D1PreparedStatement,
			readonly sqlPattern: string
		) {
			statements.set(this, { native, sqlPattern });
		}

		bind(
			...values: Parameters<D1PreparedStatement["bind"]>
		): D1PreparedStatement {
			return new WrappedStatement(
				this.native.bind(...values),
				this.sqlPattern
			);
		}

		first<T>(colName: string): Promise<T | null>;
		first<T>(): Promise<T | null>;
		async first<T>(colName?: string): Promise<T | null> {
			const startedAt = Date.now();
			try {
				const result =
					colName === undefined
						? await this.native.first<T>()
						: await this.native.first<T>(colName);
				record(this.sqlPattern, startedAt);
				return result;
			} catch (error) {
				record(this.sqlPattern, startedAt, undefined, error);
				throw error;
			}
		}

		async run<T>(): Promise<D1Result<T>> {
			const startedAt = Date.now();
			try {
				const result = await this.native.run<T>();
				record(this.sqlPattern, startedAt, result);
				return result;
			} catch (error) {
				record(this.sqlPattern, startedAt, undefined, error);
				throw error;
			}
		}

		async all<T>(): Promise<D1Result<T>> {
			const startedAt = Date.now();
			try {
				const result = await this.native.all<T>();
				record(this.sqlPattern, startedAt, result);
				return result;
			} catch (error) {
				record(this.sqlPattern, startedAt, undefined, error);
				throw error;
			}
		}

		raw<T>(options: {
			columnNames: true;
		}): Promise<[Array<string>, ...Array<T>]>;
		raw<T>(options?: { columnNames?: false }): Promise<Array<T>>;
		async raw<T>(options?: {
			columnNames?: boolean;
		}): Promise<Array<T> | [Array<string>, ...Array<T>]> {
			const startedAt = Date.now();
			try {
				const result =
					options?.columnNames === true
						? await this.native.raw<T>({ columnNames: true })
						: await this.native.raw<T>({ columnNames: false });
				record(this.sqlPattern, startedAt);
				return result;
			} catch (error) {
				record(this.sqlPattern, startedAt, undefined, error);
				throw error;
			}
		}
	}

	async function runBatch<T>(
		target: Pick<D1Database, "batch">,
		batch: Array<D1PreparedStatement>
	): Promise<Array<D1Result<T>>> {
		const queries = batch.map(
			(stmt) =>
				statements.get(stmt) ?? {
					native: stmt,
					sqlPattern: "batch query",
				}
		);
		const startedAt = Date.now();
		try {
			const results = await target.batch<T>(
				queries.map((query) => query.native)
			);
			queries.forEach((query, index) =>
				record(query.sqlPattern, startedAt, results[index])
			);
			return results;
		} catch (error) {
			// A failed batch is one failed operation; do not blame every query.
			record("batch", startedAt, undefined, error);
			throw error;
		}
	}

	return {
		prepare(sql: string): D1PreparedStatement {
			return new WrappedStatement(
				args.db.prepare(sql),
				normalizeSqlPattern(sql)
			);
		},
		batch<T>(
			batch: Array<D1PreparedStatement>
		): Promise<Array<D1Result<T>>> {
			return runBatch<T>(args.db, batch);
		},
		exec(sql: string): Promise<D1ExecResult> {
			return args.db.exec(sql);
		},
		withSession(
			constraintOrBookmark?: D1SessionBookmark | D1SessionConstraint
		): D1DatabaseSession {
			const session = args.db.withSession(constraintOrBookmark);
			return {
				prepare(sql: string): D1PreparedStatement {
					return new WrappedStatement(
						session.prepare(sql),
						normalizeSqlPattern(sql)
					);
				},
				batch<T>(
					batch: Array<D1PreparedStatement>
				): Promise<Array<D1Result<T>>> {
					return runBatch<T>(session, batch);
				},
				getBookmark(): D1SessionBookmark | null {
					return session.getBookmark();
				},
			};
		},
		dump(): Promise<ArrayBuffer> {
			return args.db.dump();
		},
	};
}

export type { D1Span, D1SpanCollector };
export { wrapD1Database };
