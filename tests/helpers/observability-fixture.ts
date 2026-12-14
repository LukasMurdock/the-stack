import type { TestContext } from "node:test";
import { z } from "zod";
import { migratedSqlite } from "./migrations";
import { createSqliteD1 } from "./sqlite-d1";
import { testBindings } from "./worker";

export type SpanAttributeValue = boolean | number | string;
export type RecordedSpan = {
	name: string;
	attributes: Record<string, SpanAttributeValue | undefined>;
	errors: Array<unknown>;
};

const wideEventSchema = z.object({
	action: z.string(),
	requestId: z.string().optional(),
	status: z.number().optional(),
	error: z.unknown().optional(),
	d1: z.unknown().optional(),
	route: z.unknown().optional(),
});

export type WideEvent = z.infer<typeof wideEventSchema>;

export function createObservabilityFixture() {
	const sqlite = migratedSqlite("core", "turret");
	const db = createSqliteD1(sqlite);
	const background: Array<Promise<unknown>> = [];
	const spans: Array<RecordedSpan> = [];
	class TestSpan implements Span {
		readonly isTraced = true;
		readonly record: RecordedSpan;
		constructor(name = "unnamed") {
			this.record = { name, attributes: {}, errors: [] };
			spans.push(this.record);
		}
		setAttribute(key: string, value: SpanAttributeValue) {
			this.record.attributes[key] = value;
			return this;
		}
		setAttributes(attributes: Parameters<Span["setAttributes"]>[0]) {
			Object.assign(this.record.attributes, attributes);
			return this;
		}
		recordException(error: Parameters<Span["recordException"]>[0]) {
			this.record.errors.push(error);
		}
		updateName(name: string) {
			this.record.name = name;
			return this;
		}
		setStatus(_status: TracingSpanStatus) {
			return this;
		}
		spanContext() {
			return {
				traceId: "test-trace",
				spanId: "test-span",
				traceFlags: 1,
			};
		}
		end() {}
	}
	const tracing: Tracing = {
		enterSpan<T, A extends Array<unknown>>(
			name: string,
			operation: (span: Span, ...args: A) => T,
			...args: A
		): T {
			return operation(new TestSpan(name), ...args);
		},
		startActiveSpan<T, A extends Array<unknown>>(
			name: string,
			operation: (span: Span, ...args: A) => T,
			...args: A
		): T {
			return operation(new TestSpan(name), ...args);
		},
		startSpan: (name) => new TestSpan(name),
		getActiveSpan: () => undefined,
		Span: TestSpan,
	};
	const ctx: ExecutionContext = {
		waitUntil(promise: Promise<unknown>) {
			background.push(promise);
		},
		passThroughOnException() {},
		abort() {
			throw new Error("aborted");
		},
		props: {},
		tracing,
	};
	const env = testBindings({
		APP_ENV: "local",
		APP_URL: "http://localhost:4321",
		TURRET_MODE: "off",
		TURRET_DB: db,
		CORE_DB: db,
		CF_VERSION_METADATA: { id: "version-1", tag: "", timestamp: "" },
	});
	return {
		sqlite,
		db,
		env,
		ctx,
		spans,
		background,
		async flush() {
			await Promise.all(background);
		},
	};
}

export function captureLogs(t: TestContext): Array<Array<unknown>> {
	const logs: Array<Array<unknown>> = [];
	for (const level of ["log", "info", "warn", "error"] as const) {
		t.mock.method(console, level, (...args: Array<unknown>) => {
			logs.push(args);
		});
	}
	return logs;
}

export function wideEvents(logs: Array<Array<unknown>>): Array<WideEvent> {
	const events: Array<WideEvent> = [];
	for (const value of logs.flat()) {
		const parsed = wideEventSchema.safeParse(value);
		if (parsed.success) {
			events.push(parsed.data);
		}
	}
	return events;
}
