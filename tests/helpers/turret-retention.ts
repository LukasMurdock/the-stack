import { makeTurretDb } from "../../src/bindings/d1/turret/db";
import { replayChunkKey } from "../../src/worker/turret/retention";
import { FakeR2Bucket } from "./fake-r2";
import { migratedSqlite } from "./migrations";
import { createSqliteD1 } from "./sqlite-d1";

export async function bucketWith(
	keys: Iterable<string>,
	beforeDelete?: (key: string) => void
) {
	const bucket = new FakeR2Bucket(beforeDelete);
	for (const key of keys) {
		await bucket.put(key, "{}");
	}
	return bucket;
}

export function storedKeys(bucket: FakeR2Bucket) {
	return new Set(bucket.objects.keys());
}

export function createTurretRetentionFixture() {
	const sqlite = migratedSqlite("turret");
	const db = makeTurretDb(createSqliteD1(sqlite));
	function session(id: string, expiry: number, chunks: number) {
		sqlite
			.prepare(
				"INSERT INTO turret_sessions (session_id, started_at, user_id, policy_version, retention_expires_at, created_at, updated_at) VALUES (?, 0, 'user', 'v1', ?, 0, 0)"
			)
			.run(id, expiry);
		for (let seq = 0; seq < chunks; seq++) {
			sqlite
				.prepare(
					"INSERT INTO turret_session_chunks (session_id, seq, r2_key, size, created_at) VALUES (?, ?, ?, 1, 0)"
				)
				.run(id, seq, replayChunkKey(id, seq));
		}
	}
	return { sqlite, db, session };
}
