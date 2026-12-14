import { z } from "zod";
import { productErrorSchema } from "../contracts/operation";
import { hc } from "hono/client";
import type { ClientResponse } from "hono/client";
import type { SuccessStatusCode } from "hono/utils/http-status";
import type { ApiType } from "../worker/api";

let requestHeaders: () => Record<string, string> = () => ({});

// Application startup supplies optional request metadata. Transport has no
// dependency on the feature producing it.
export function setApiRequestHeaders(headers: () => Record<string, string>) {
	requestHeaders = headers;
}
const apiClient = hc<ApiType>("/api", { headers: () => requestHeaders() });

type ApiClient = typeof apiClient;

type ApiErrorPayload = {
	error?: string;
	message?: string;
};

type JsonResponseLike = Pick<Response, "ok" | "status" | "json">;

const fallbackErrorPayloadSchema = z.object({
	message: z.string().optional(),
	error: z.string().optional(),
});

const jsonValueSchema = z.json();
type JsonValue = z.infer<typeof jsonValueSchema>;

type ParsedJsonResult = { ok: true; value: JsonValue } | { ok: false };

class ApiError extends Error {
	status: number;
	payload?: unknown;
	fields?: Record<string, string>;
	code?: string;

	constructor(args: { message: string; status: number; payload?: unknown }) {
		super(args.message);
		this.name = "ApiError";
		this.status = args.status;
		this.payload = args.payload;
	}
}

async function tryParseJson(res: JsonResponseLike): Promise<ParsedJsonResult> {
	try {
		const raw: unknown = await res.json();
		const parsed = jsonValueSchema.safeParse(raw);
		if (!parsed.success) {
			return { ok: false };
		}
		return { ok: true, value: parsed.data };
	} catch {
		return { ok: false };
	}
}

function errorMessageFromPayload(
	payload: JsonValue | undefined,
	status: number
): string {
	const outcome = productErrorSchema.safeParse(payload);
	if (outcome.success) {
		return outcome.data.error.message;
	}
	const fallback = fallbackErrorPayloadSchema.safeParse(payload);
	if (fallback.success) {
		if (fallback.data.message !== undefined) {
			return fallback.data.message;
		}
		if (fallback.data.error !== undefined) {
			return fallback.data.error;
		}
	}
	return `Request failed: ${status}`;
}

type SuccessJson<R> =
	R extends ClientResponse<infer T, infer Status, infer Format>
		? Format extends "json"
			? Status extends SuccessStatusCode
				? T
				: never
			: never
		: unknown;

// A decoder must accept the RPC wire payload; its output may intentionally transform it.
function jsonOrThrow<R extends JsonResponseLike, S extends z.ZodType>(
	res: R,
	schema: S &
		(unknown extends SuccessJson<R>
			? unknown
			: NoInfer<SuccessJson<R>> extends z.input<S>
				? unknown
				: never)
): Promise<z.output<S>>;
function jsonOrThrow<R extends JsonResponseLike>(
	res: R
): Promise<SuccessJson<R>>;
async function jsonOrThrow(res: JsonResponseLike, schema?: z.ZodType) {
	const parsed = await tryParseJson(res);
	const payload = parsed.ok ? parsed.value : undefined;
	if (!res.ok) {
		const outcome = productErrorSchema.safeParse(payload);
		const message = errorMessageFromPayload(payload, res.status);
		const error = new ApiError({ message, status: res.status, payload });
		if (outcome.success) {
			error.code = outcome.data.error.code;
			error.fields = outcome.data.error.fields;
		}
		throw error;
	}
	if (!parsed.ok) {
		throw new ApiError({
			message: "The server returned an invalid JSON response.",
			status: res.status,
		});
	}
	if (schema) {
		return schema.parse(parsed.value);
	}
	// RPC supplies the static contract; a schema additionally validates runtime data.
	return parsed.value;
}

export { apiClient, jsonOrThrow, ApiError };
export type { ApiClient, ApiErrorPayload };
