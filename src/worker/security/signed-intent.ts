// Versioned, purpose-scoped HMAC-SHA256 signed intents (`si1`) and key-ring
// primitives built directly on Web Crypto (`crypto.subtle`) so they run
// identically on Cloudflare Workers and Node with zero external dependencies.

export const DEFAULT_SIGNED_INTENT_TTL_MS = 4 * 60 * 60 * 1000;

const SIGNED_INTENT_VERSION = "si1";
const SIGNED_INTENT_PATTERN =
	/^si1\.(\d{1,16})\.([0-9a-f]{32})\.([0-9a-f]{64})$/;
const HEX_64_PATTERN = /^[a-f0-9]{64}$/;

export type JsonValue =
	| string
	| number
	| boolean
	| null
	| ReadonlyArray<JsonValue>
	| { readonly [key: string]: JsonValue | undefined };

function isStringArray(
	value: string | ReadonlyArray<string>
): value is ReadonlyArray<string> {
	return Array.isArray(value);
}

function isJsonArray(value: JsonValue): value is ReadonlyArray<JsonValue> {
	return Array.isArray(value);
}

function isJsonRecord(
	value: JsonValue
): value is { readonly [key: string]: JsonValue | undefined } {
	return Object.prototype.toString.call(value) === "[object Object]";
}

// Accepts a single secret, comma-separated secret ring (newest first for
// zero-downtime key rotation), or array of secrets.
export function parseKeyRing(
	secrets: string | ReadonlyArray<string>
): Array<string> {
	const raw = isStringArray(secrets) ? secrets : secrets.split(",");
	return raw.flatMap((item) => {
		const trimmed = item.trim();
		return trimmed.length > 0 ? [trimmed] : [];
	});
}

function compareKeys(a: string, b: string): number {
	if (a < b) {
		return -1;
	}
	if (a > b) {
		return 1;
	}
	return 0;
}

function canonicalizeJson(value: JsonValue | undefined): JsonValue {
	if (value === undefined || value === null) {
		return null;
	}
	if (isJsonArray(value)) {
		return value.map((item) => canonicalizeJson(item));
	}
	if (isJsonRecord(value)) {
		const sortedEntries = Object.entries(value)
			.flatMap(([key, entry]): Array<[string, JsonValue]> =>
				entry === undefined ? [] : [[key, canonicalizeJson(entry)]]
			)
			.sort(([a], [b]) => compareKeys(a, b));
		return Object.fromEntries(sortedEntries);
	}
	return value;
}

// Canonical JSON serialization with recursively sorted object keys (omitting
// undefined properties) so semantically identical claims produce identical MACs.
export function canonicalIntentJson(value: JsonValue | undefined): string {
	return JSON.stringify(canonicalizeJson(value));
}

export async function hmacSha256Hex(
	key: string,
	message: string
): Promise<string> {
	const keyBytes = new TextEncoder().encode(key);
	const cryptoKey = await crypto.subtle.importKey(
		"raw",
		keyBytes,
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"]
	);
	const sig = await crypto.subtle.sign(
		"HMAC",
		cryptoKey,
		new TextEncoder().encode(message)
	);
	const bytes = new Uint8Array(sig);
	let hex = "";
	for (const b of bytes) {
		hex += b.toString(16).padStart(2, "0");
	}
	return hex;
}

export function constantTimeHexEqual(
	expectedHex: string,
	candidateHex: string
): boolean {
	if (
		!HEX_64_PATTERN.test(expectedHex) ||
		!HEX_64_PATTERN.test(candidateHex)
	) {
		return false;
	}
	let diff = expectedHex.length ^ candidateHex.length;
	for (let i = 0; i < expectedHex.length; i++) {
		diff |= expectedHex.charCodeAt(i) ^ candidateHex.charCodeAt(i);
	}
	return diff === 0;
}

export interface SignedIntentScope<
	Claims extends JsonValue = Record<string, never>,
> {
	readonly purpose: string;
	readonly subject: string;
	readonly target: string;
	readonly claims?: Claims | undefined;
}

export interface MintSignedIntentOptions {
	readonly ttlMs?: number | undefined;
	readonly now?: number | undefined;
	readonly nonce?: string | undefined;
}

export type SignedIntentStatus = "valid" | "expired" | "invalid";

function intentSigningKey(secret: string, purpose: string): string {
	return `stack-si1:${purpose}:${secret}`;
}

function intentEnvelope<Claims extends JsonValue>(
	scope: SignedIntentScope<Claims>,
	expiresAt: string,
	nonce: string
): string {
	return canonicalIntentJson({
		v: 1,
		purpose: scope.purpose,
		subject: scope.subject,
		target: scope.target,
		expiresAt,
		nonce,
		...(scope.claims !== undefined && { claims: scope.claims }),
	});
}

export async function mintSignedIntent<
	Claims extends JsonValue = Record<string, never>,
>(
	secrets: string | ReadonlyArray<string>,
	scope: SignedIntentScope<Claims>,
	options: MintSignedIntentOptions = {}
): Promise<string> {
	const [primary] = parseKeyRing(secrets);
	if (!primary) {
		throw new Error("Missing signed intent secret.");
	}
	const now = options.now ?? Date.now();
	const ttlMs = options.ttlMs ?? DEFAULT_SIGNED_INTENT_TTL_MS;
	const expiresAt = String(Math.trunc(now + ttlMs));
	const nonce = options.nonce ?? crypto.randomUUID().replaceAll("-", "");
	if (!/^[0-9a-f]{32}$/.test(nonce)) {
		throw new RangeError(
			"Signed intent nonce must be 32 lowercase hex characters."
		);
	}
	const mac = await hmacSha256Hex(
		intentSigningKey(primary, scope.purpose),
		intentEnvelope(scope, expiresAt, nonce)
	);
	return `${SIGNED_INTENT_VERSION}.${expiresAt}.${nonce}.${mac}`;
}

export async function signedIntentStatus<
	Claims extends JsonValue = Record<string, never>,
>(
	secrets: string | ReadonlyArray<string>,
	token: string,
	scope: SignedIntentScope<Claims>,
	now = Date.now()
): Promise<SignedIntentStatus> {
	const match = SIGNED_INTENT_PATTERN.exec(token);
	const [, expiresAt, nonce, mac] = match ?? [];
	if (!expiresAt || !nonce || !mac) {
		return "invalid";
	}
	const envelope = intentEnvelope(scope, expiresAt, nonce);
	for (const secret of parseKeyRing(secrets)) {
		const expected = await hmacSha256Hex(
			intentSigningKey(secret, scope.purpose),
			envelope
		);
		if (constantTimeHexEqual(expected, mac)) {
			return Number(expiresAt) <= now ? "expired" : "valid";
		}
	}
	return "invalid";
}

export async function verifySignedIntent<
	Claims extends JsonValue = Record<string, never>,
>(
	secrets: string | ReadonlyArray<string>,
	token: string,
	scope: SignedIntentScope<Claims>,
	now = Date.now()
): Promise<boolean> {
	return (await signedIntentStatus(secrets, token, scope, now)) === "valid";
}

export function defineSignedIntent<
	Claims extends JsonValue = Record<string, never>,
>(spec: { readonly purpose: string; readonly ttlMs?: number | undefined }) {
	const ttlMs = spec.ttlMs ?? DEFAULT_SIGNED_INTENT_TTL_MS;
	return {
		purpose: spec.purpose,
		ttlMs,
		mint: (
			secrets: string | ReadonlyArray<string>,
			scope: Omit<SignedIntentScope<Claims>, "purpose">,
			options?: Omit<MintSignedIntentOptions, "ttlMs">
		) =>
			mintSignedIntent(
				secrets,
				{ ...scope, purpose: spec.purpose },
				{ ...options, ttlMs }
			),
		status: (
			secrets: string | ReadonlyArray<string>,
			token: string,
			scope: Omit<SignedIntentScope<Claims>, "purpose">,
			now?: number
		) =>
			signedIntentStatus(
				secrets,
				token,
				{ ...scope, purpose: spec.purpose },
				now
			),
		verify: (
			secrets: string | ReadonlyArray<string>,
			token: string,
			scope: Omit<SignedIntentScope<Claims>, "purpose">,
			now?: number
		) =>
			verifySignedIntent(
				secrets,
				token,
				{ ...scope, purpose: spec.purpose },
				now
			),
	};
}
