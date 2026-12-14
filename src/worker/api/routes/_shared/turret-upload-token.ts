import { z } from "zod";
import {
	constantTimeHexEqual,
	hmacSha256Hex,
	parseKeyRing,
} from "../../../security/signed-intent";

const uploadTokenPayloadSchema = z.object({
	sid: z.string().min(1),
	exp: z.number().finite(),
	pv: z.string().min(1),
});

type UploadTokenPayload = z.infer<typeof uploadTokenPayloadSchema>;

function base64UrlEncode(bytes: Uint8Array): string {
	let binary = "";
	for (const byte of bytes) {
		binary += String.fromCharCode(byte);
	}
	const b64 = btoa(binary);
	return b64.replaceAll("+", "-").replaceAll("/", "_").replaceAll(/=+$/g, "");
}

function base64UrlDecodeToBytes(b64url: string): Uint8Array {
	const b64 = b64url
		.replaceAll("-", "+")
		.replaceAll("_", "/")
		.padEnd(Math.ceil(b64url.length / 4) * 4, "=");
	const binary = atob(b64);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) {
		bytes[i] = binary.charCodeAt(i);
	}
	return bytes;
}

// Signs with the primary (first) key in a single key or comma-separated ring.
async function signUploadToken(
	keyOrRing: string | ReadonlyArray<string>,
	payload: UploadTokenPayload
): Promise<string> {
	const [primary] = parseKeyRing(keyOrRing);
	if (!primary) {
		throw new Error("Missing Turret signing key.");
	}
	const payloadJson = JSON.stringify(payload);
	const payloadB64 = base64UrlEncode(new TextEncoder().encode(payloadJson));
	const sigHex = await hmacSha256Hex(primary, payloadB64);
	return `${payloadB64}.${sigHex}`;
}

// Verifies against every key in the ring (newest first) for zero-downtime
// TURRET_SIGNING_KEY rotation while keeping wire compatibility.
async function verifyUploadToken(
	keyOrRing: string | ReadonlyArray<string>,
	token: string,
	nowMs: number
): Promise<UploadTokenPayload | null> {
	const parts = token.split(".");
	if (parts.length !== 2) {
		return null;
	}
	const [payloadB64, sigHex] = parts;
	if (!payloadB64 || !sigHex) {
		return null;
	}

	let matched = false;
	for (const key of parseKeyRing(keyOrRing)) {
		const expected = await hmacSha256Hex(key, payloadB64);
		if (constantTimeHexEqual(expected, sigHex)) {
			matched = true;
			break;
		}
	}
	if (!matched) {
		return null;
	}

	const payloadJson = new TextDecoder().decode(
		base64UrlDecodeToBytes(payloadB64)
	);

	let payloadUnknown: unknown;
	try {
		payloadUnknown = JSON.parse(payloadJson);
	} catch {
		return null;
	}
	const parsed = uploadTokenPayloadSchema.safeParse(payloadUnknown);
	if (!parsed.success) {
		return null;
	}
	const payload = parsed.data;

	if (nowMs >= payload.exp) {
		return null;
	}

	return payload;
}

export type { UploadTokenPayload };
export { signUploadToken, verifyUploadToken };
