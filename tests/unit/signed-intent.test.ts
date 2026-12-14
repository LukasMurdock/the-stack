import assert from "node:assert/strict";
import test from "node:test";
import {
	canonicalIntentJson,
	defineSignedIntent,
	mintSignedIntent,
	signedIntentStatus,
} from "../../src/worker/security/signed-intent";
import {
	signUploadToken,
	verifyUploadToken,
} from "../../src/worker/api/routes/_shared/turret-upload-token";

const resourceApprovalIntent = defineSignedIntent<{ revision: number }>({
	purpose: "resource.approve",
	ttlMs: 60_000,
});

test("si1 signed intents bind purpose, subject, target, claims, and TTL cleanly", async () => {
	const now = 1_700_000_000_000;
	const token = await resourceApprovalIntent.mint(
		"secret-v1",
		{ subject: "user-1", target: "resource-99", claims: { revision: 3 } },
		{ now }
	);
	assert.match(token, /^si1\.\d+\.[0-9a-f]{32}\.[0-9a-f]{64}$/);
	assert.equal(
		await resourceApprovalIntent.status(
			"secret-v1",
			token,
			{
				subject: "user-1",
				target: "resource-99",
				claims: { revision: 3 },
			},
			now + 1000
		),
		"valid"
	);
	assert.equal(
		await resourceApprovalIntent.status(
			"secret-v1",
			token,
			{
				subject: "user-1",
				target: "resource-99",
				claims: { revision: 3 },
			},
			now + 60_000
		),
		"expired"
	);
	assert.equal(
		await resourceApprovalIntent.status(
			"secret-v1",
			token,
			{
				subject: "user-1",
				target: "resource-99",
				claims: { revision: 4 },
			},
			now + 1000
		),
		"invalid"
	);
	assert.equal(
		await signedIntentStatus(
			"secret-v1",
			token,
			{
				purpose: "resource.cancel",
				subject: "user-1",
				target: "resource-99",
				claims: { revision: 3 },
			},
			now + 1000
		),
		"invalid"
	);
});

test("si1 and turret upload tokens support zero-downtime key-ring rotation", async () => {
	const now = 1_700_000_000_000;
	const token = await mintSignedIntent(
		"old-key",
		{ purpose: "invite.accept", subject: "anon", target: "inv-1" },
		{ now, ttlMs: 30_000 }
	);
	assert.equal(
		await signedIntentStatus(
			"new-key,old-key",
			token,
			{ purpose: "invite.accept", subject: "anon", target: "inv-1" },
			now + 1000
		),
		"valid"
	);
	assert.equal(
		await signedIntentStatus(
			"new-key",
			token,
			{ purpose: "invite.accept", subject: "anon", target: "inv-1" },
			now + 1000
		),
		"invalid"
	);

	const uploadToken = await signUploadToken("old-key", {
		sid: "sess-1",
		exp: now + 60_000,
		pv: "1",
	});
	const verified = await verifyUploadToken(
		"new-key,old-key",
		uploadToken,
		now + 1000
	);
	assert.deepEqual(verified, { sid: "sess-1", exp: now + 60_000, pv: "1" });
	assert.equal(
		await verifyUploadToken("new-key", uploadToken, now + 1000),
		null
	);
});

test("canonicalIntentJson orders nested keys deterministically and omits undefined", () => {
	assert.equal(
		canonicalIntentJson({ b: 1, a: { y: 2, x: 1, z: undefined } }),
		canonicalIntentJson({ a: { x: 1, y: 2 }, b: 1 })
	);
});
