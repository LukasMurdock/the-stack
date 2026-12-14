import assert from "node:assert/strict";
import test from "node:test";
import {
	cleanupTurretStorage,
	readRetainedReplay,
	replayChunkKey,
} from "../../src/worker/turret/retention";
import { FakeR2Bucket } from "../helpers/fake-r2";
import { readSqlRow } from "../helpers/sqlite-d1";
import {
	bucketWith,
	createTurretRetentionFixture,
	storedKeys,
} from "../helpers/turret-retention";

test("expiry hides replay immediately; cleanup is bounded and preserves live data", async (t) => {
	const f = createTurretRetentionFixture();
	t.after(() => f.sqlite.close());
	f.session("expired", 1000, 103);
	f.session("live", 1001, 1);
	const bucket = await bucketWith(
		[
			...Array.from({ length: 103 }, (_, seq) =>
				replayChunkKey("expired", seq)
			),
			replayChunkKey("live", 0),
		],
		(key) => {
			// References must still exist when deletion starts.
			assert.equal(
				f.sqlite
					.prepare(
						"SELECT count(*) FROM turret_session_chunks WHERE r2_key = ?"
					)
					.pluck()
					.get(key),
				1
			);
		}
	);
	assert.equal(await readRetainedReplay(f.db, "expired", 1000), undefined);
	assert.equal(
		(await readRetainedReplay(f.db, "live", 1000))?.sessionId,
		"live"
	);
	assert.deepEqual(await cleanupTurretStorage(f.db, bucket, 1000), {
		deletedSessions: 0,
		deletedChunks: 99,
	});
	assert.equal(
		readSqlRow(f.sqlite, "SELECT count(*) AS n FROM turret_sessions").n,
		2
	);
	assert.deepEqual(await cleanupTurretStorage(f.db, bucket, 1000), {
		deletedSessions: 1,
		deletedChunks: 4,
	});
	assert.deepEqual(storedKeys(bucket), new Set([replayChunkKey("live", 0)]));
	assert.equal(
		readSqlRow(f.sqlite, "SELECT count(*) AS n FROM turret_session_chunks")
			.n,
		1
	);
	assert.deepEqual(await cleanupTurretStorage(f.db, bucket, 1000), {
		deletedSessions: 0,
		deletedChunks: 0,
	});
});

test("R2 and database failures preserve enough metadata to retry", async (t) => {
	const f = createTurretRetentionFixture();
	t.after(() => f.sqlite.close());
	f.session("expired", 1000, 2);
	let r2Available = false;
	const bucket = await bucketWith(
		[replayChunkKey("expired", 0), replayChunkKey("expired", 1)],
		(key) => {
			if (!r2Available && key === replayChunkKey("expired", 1)) {
				throw new Error("R2 unavailable after partial deletion");
			}
		}
	);
	await assert.rejects(
		cleanupTurretStorage(f.db, bucket, 1000),
		/R2 unavailable/
	);
	assert.deepEqual(
		storedKeys(bucket),
		new Set([replayChunkKey("expired", 1)])
	);
	assert.equal(
		readSqlRow(f.sqlite, "SELECT count(*) AS n FROM turret_session_chunks")
			.n,
		2
	);
	r2Available = true;
	f.sqlite.exec(
		"CREATE TRIGGER fail_chunk_delete BEFORE DELETE ON turret_session_chunks BEGIN SELECT RAISE(ABORT, 'storage unavailable'); END"
	);
	await assert.rejects(
		cleanupTurretStorage(f.db, bucket, 1000),
		/Failed query/
	);
	assert.equal(bucket.objects.size, 0);
	assert.equal(
		readSqlRow(f.sqlite, "SELECT count(*) AS n FROM turret_sessions").n,
		1
	);
	f.sqlite.exec("DROP TRIGGER fail_chunk_delete");
	assert.deepEqual(await cleanupTurretStorage(f.db, bucket, 1000), {
		deletedSessions: 1,
		deletedChunks: 2,
	});
});

test("cleanup limits session batches, removes legacy linked telemetry and keeps feedback", async (t) => {
	const f = createTurretRetentionFixture();
	t.after(() => f.sqlite.close());
	for (let i = 0; i < 11; i++) {
		f.session(`expired-${i}`, 1000, 0);
	}
	f.sqlite.exec(
		"INSERT INTO turret_session_errors (id, session_id, ts, source, created_at) VALUES ('legacy', 'expired-0', 0, 'window', 0)"
	);
	f.sqlite.exec(
		"INSERT INTO turret_user_feedback (id, session_id, user_id, ts, kind, message, created_at, updated_at) VALUES ('legacy', 'expired-0', 'user', 0, 'bug', 'Legacy feedback', 0, 0)"
	);
	f.sqlite.exec(
		"INSERT INTO turret_issue_feedback (feedback_id, fingerprint, created_at) VALUES ('legacy', 'report:legacy', 0)"
	);
	f.sqlite.exec(
		"INSERT INTO turret_outcome_attempts (id, workflow, session_id, user_id, started_at, last_event_at, expires_at, created_at) VALUES ('attempt', 'invitation.accept', 'expired-0', 'user', 0, 0, 5000, 0)"
	);
	const bucket = new FakeR2Bucket(() =>
		assert.fail("No replay objects to delete")
	);
	assert.equal(
		(await cleanupTurretStorage(f.db, bucket, 1000)).deletedSessions,
		10
	);
	assert.equal(
		readSqlRow(f.sqlite, "SELECT count(*) AS n FROM turret_sessions").n,
		1
	);
	assert.equal(
		readSqlRow(f.sqlite, "SELECT count(*) AS n FROM turret_session_errors")
			.n,
		0
	);
	assert.equal(
		readSqlRow(f.sqlite, "SELECT count(*) AS n FROM turret_user_feedback")
			.n,
		1
	);
	assert.equal(
		readSqlRow(
			f.sqlite,
			"SELECT count(*) AS n FROM turret_outcome_attempts"
		).n,
		0
	);
	// A report, and its issue link, outlive the session it came from.
	assert.equal(
		readSqlRow(f.sqlite, "SELECT count(*) AS n FROM turret_issue_feedback")
			.n,
		1
	);
	assert.equal(
		(await cleanupTurretStorage(f.db, bucket, 1000)).deletedSessions,
		1
	);
});

test("prefix cleanup resumes orphaned objects without chunk metadata", async (t) => {
	const f = createTurretRetentionFixture();
	t.after(() => f.sqlite.close());
	f.session("expired", 1000, 0);
	const bucket = await bucketWith(
		Array.from({ length: 100 }, (_, seq) => replayChunkKey("expired", seq))
	);
	assert.equal(
		(await cleanupTurretStorage(f.db, bucket, 1000)).deletedSessions,
		0
	);
	assert.equal(bucket.objects.size, 1);
	assert.equal(
		readSqlRow(f.sqlite, "SELECT count(*) AS n FROM turret_sessions").n,
		1
	);
	assert.equal(
		(await cleanupTurretStorage(f.db, bucket, 1000)).deletedSessions,
		1
	);
	assert.equal(bucket.objects.size, 0);
});
