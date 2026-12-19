// 전체 마이그레이션으로 만든 스키마에서 백업 → 복원 왕복을 검증한다. 운영 DB에는 접속하지 않는다.
//
//   PGLITE_MODULE=<pglite 경로> PGLITE_PGCRYPTO=<pglite/contrib/pgcrypto 경로> node --test supabase/tests/backup-restore.test.mjs
//   (미설치면 임시 디렉터리에 `npm i @electric-sql/pglite` 후 두 경로를 넘긴다. python3 필요)
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const { PGlite } = await import(process.env.PGLITE_MODULE ?? '@electric-sql/pglite');
const { pgcrypto } = await import(process.env.PGLITE_PGCRYPTO ?? '@electric-sql/pglite/contrib/pgcrypto');

const migrationsDir = fileURLToPath(new URL('../migrations/', import.meta.url));
const converter = fileURLToPath(new URL('../../.github/scripts/backup-to-sql.py', import.meta.url));

// backup-tables.py와 같은 테이블 · 순서. 정렬은 PK.
const TABLES = [
  ['horoscopes', 'id'],
  ['user_devices', 'id'],
  ['notification_log', 'notification_type, date, scheduled_time'],
  ['question_answers', 'id'],
  ['question_answer_likes', 'answer_id, device_id'],
  ['question_answer_reports', 'answer_id, device_id'],
  ['question_answer_replies', 'id'],
  ['question_answer_reply_likes', 'reply_id, device_id'],
  ['question_answer_reply_reports', 'reply_id, device_id'],
  ['gogo_horoscopes', 'date, zodiac_sign'],
  ['mezamashi_horoscopes', 'date, zodiac_sign'],
  ['community_bans', 'device_id'],
  ['community_moderation_events', 'id'],
];

const device = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

async function freshDb() {
  const db = new PGlite({ extensions: { pgcrypto } });
  // Supabase가 미리 만들어 두는 역할 · 스키마를 흉내 낸다.
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    grant usage on schema public to anon, authenticated, service_role;
    create schema extensions;
  `);
  for (const name of (await readdir(migrationsDir)).filter((f) => f.endsWith('.sql')).sort()) {
    await db.exec(await readFile(join(migrationsDir, name), 'utf8'));
  }
  return db;
}

// 실제 앱 경로(anon + 트리거)로 데이터를 만든다. 카운트와 moderation 이벤트는 트리거가 채운다.
async function seed(db) {
  await db.exec(`
    insert into horoscopes (date, zodiac_sign, zodiac_name, rank, advice, advice_ko)
      values ('2026-12-18', 'leo', 'しし座', 1, '良い日', '좋은 날'), ('2026-12-18', 'aries', 'おひつじ座', 2, '普通', '보통');
    insert into notification_log (date, notification_type, scheduled_time, status)
      values ('2026-12-18', 'daily_horoscope', '06:00', 'succeeded'), ('2026-12-18', 'daily_horoscope', '06:30', 'succeeded');
  `);
  await db.exec('set role anon');
  await db.query(`insert into user_devices (device_id, zodiac_sign, push_token, platform) values ($1, 'leo', 'ExponentPushToken[a]', 'ios'), ($2, 'aries', null, 'android')`, [device(1), device(2)]);
  const a1 = (await db.query(`insert into question_answers (question_date, device_id, zodiac_sign, body) values ('2026-12-18', $1, 'leo', '첫 답변') returning id`, [device(1)])).rows[0].id;
  const a2 = (await db.query(`insert into question_answers (question_date, device_id, body) values ('2026-12-18', $1, '두 번째 답변') returning id`, [device(2)])).rows[0].id;
  const r1 = (await db.query(`insert into question_answer_replies (answer_id, device_id, body) values ($1, $2, '답글') returning id`, [a1, device(3)])).rows[0].id;
  for (const n of [4, 5, 6]) await db.query(`insert into question_answer_likes (answer_id, device_id) values ($1, $2)`, [a1, device(n)]);
  await db.query(`insert into question_answer_reply_likes (reply_id, device_id) values ($1, $2)`, [r1, device(4)]);
  for (const n of [7, 8, 9, 10]) await db.query(`insert into question_answer_reports (answer_id, device_id, reason) values ($1, $2, 'spam')`, [a1, device(n)]);
  await db.query(`insert into question_answer_reply_reports (reply_id, device_id, reason) values ($1, $2, 'abuse')`, [r1, device(11)]);
  await db.query(`select submit_community_block('answer', $1, $2)`, [a2, device(12)]);
  await db.exec('reset role');

  // 운영자 처리 이력: 하나는 기각, 나머지(답변 작성자)는 숨김 + 차단.
  const event = (await db.query(`select id from community_moderation_events where target_kind = 'reply'`)).rows[0].id;
  await db.query(`select resolve_community_event($1, 'dismiss', '오신고')`, [event]);
  const another = (await db.query(`select id from community_moderation_events where target_id = $1 limit 1`, [a1])).rows[0].id;
  await db.query(`select resolve_community_event($1, 'remove_and_ban', '스팸')`, [another]);
  return { a1, a2, r1 };
}

async function snapshot(db) {
  const out = {};
  for (const [table, order] of TABLES) {
    out[table] = (await db.query(`select to_jsonb(t) as row from public.${table} t order by ${order}`)).rows.map((r) => r.row);
  }
  return out;
}

// backup-tables.py와 같은 형식(테이블별 JSONL + manifest.json)으로 쓴다.
async function writeBackup(dir, snap) {
  const counts = {};
  for (const [table] of TABLES) {
    counts[table] = snap[table].length;
    await writeFile(join(dir, `${table}.jsonl`), snap[table].map((r) => JSON.stringify(r) + '\n').join(''));
  }
  await writeFile(join(dir, 'manifest.json'), JSON.stringify({ counts, page_size: 500, tables: TABLES.map(([t]) => t) }));
}

async function restore(db, backupDir) {
  const sqlDir = join(backupDir, 'sql');
  execFileSync('python3', ['-I', converter, backupDir, sqlDir], { stdio: 'pipe' });
  const files = (await readdir(sqlDir)).sort();
  for (const name of files.filter((f) => f !== '99_verify.sql')) await db.exec(await readFile(join(sqlDir, name), 'utf8'));
  return (await db.query(await readFile(join(sqlDir, '99_verify.sql'), 'utf8'))).rows;
}

async function withBackup(fn) {
  const source = await freshDb();
  const dir = await mkdtemp(join(tmpdir(), 'ohaasa-restore-'));
  try {
    const ids = await seed(source);
    const before = await snapshot(source);
    await writeBackup(dir, before);
    await fn({ source, dir, before, ids });
  } finally {
    await source.close();
    await rm(dir, { recursive: true, force: true });
  }
}

test('seed는 트리거 경로를 실제로 탄다(검증 전제)', async () => {
  await withBackup(async ({ before }) => {
    const a1 = before.question_answers.find((a) => a.body === '첫 답변');
    assert.equal(a1.like_count, 3);
    assert.equal(a1.report_count, 4);
    assert.ok(a1.hidden_at, '신고 4건이면 자동 숨김');
    assert.equal(before.community_moderation_events.length, 6); // 신고 4 + 답글 신고 1 + 차단 1
    assert.deepEqual(new Set(before.community_moderation_events.map((e) => e.status)), new Set(['dismissed', 'removed', 'pending']));
    assert.equal(before.community_bans.length, 1);
  });
});

test('빈 DB(전체 마이그레이션)에 복원하면 모든 테이블이 백업과 같다', async () => {
  await withBackup(async ({ dir, before }) => {
    const target = await freshDb();
    try {
      const verify = await restore(target, dir);
      for (const row of verify) assert.equal(Number(row.mismatch), 0, row.check);
      const after = await snapshot(target);
      for (const [table] of TABLES) assert.deepEqual(after[table], before[table], table);
    } finally {
      await target.close();
    }
  });
});

test('where 절 사고(삭제 · 수정) 뒤 덮어쓰면 백업 상태로 돌아가고 카운트 · 이벤트가 늘지 않는다', async () => {
  await withBackup(async ({ source, dir, before, ids }) => {
    await source.query(`delete from question_answers where id = $1`, [ids.a1]); // likes · reports · replies cascade
    await source.query(`update question_answers set body = '망가짐', like_count = 99 where id = $1`, [ids.a2]);
    await source.exec(`update user_devices set notifications_enabled = false; delete from community_bans;
                       update community_moderation_events set status = 'pending', resolved_at = null, resolution_note = null;`);

    const verify = await restore(source, dir);
    for (const row of verify) assert.equal(Number(row.mismatch), 0, row.check);
    const after = await snapshot(source);
    for (const [table] of TABLES) assert.deepEqual(after[table], before[table], table);
  });
});

test('복원 후 집계는 실제 행 수로 다시 맞춘다(테이블마다 백업 시점이 다를 때)', async () => {
  await withBackup(async ({ dir, before }) => {
    // 답변을 뜬 뒤 좋아요가 하나 더 생긴 상태를 흉내 낸다: 좋아요 파일에만 한 행이 더 있다.
    const a1 = before.question_answers.find((a) => a.body === '첫 답변');
    const extra = { answer_id: a1.id, device_id: device(99), created_at: '2026-12-18T00:00:00+00:00' };
    const likes = [...before.question_answer_likes, extra];
    await writeFile(join(dir, 'question_answer_likes.jsonl'), likes.map((r) => JSON.stringify(r) + '\n').join(''));
    const manifest = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8'));
    manifest.counts.question_answer_likes = likes.length;
    await writeFile(join(dir, 'manifest.json'), JSON.stringify(manifest));

    const target = await freshDb();
    try {
      const verify = await restore(target, dir);
      for (const row of verify) assert.equal(Number(row.mismatch), 0, row.check);
      const count = (await target.query(`select like_count from question_answers where id = $1`, [a1.id])).rows[0].like_count;
      assert.equal(count, 4);
    } finally {
      await target.close();
    }
  });
});

test('역할별 권한: 신고 · 운영 테이블은 anon에게 닫혀 있고, service_role은 백업 테이블을 모두 읽는다', async () => {
  const db = await freshDb();
  try {
    await db.exec('set role anon');
    for (const table of ['question_answer_reports', 'question_answer_reply_reports', 'community_bans', 'community_moderation_events', 'notification_log']) {
      await assert.rejects(db.query(`select 1 from public.${table} limit 1`), /permission denied/, table);
    }
    await db.exec('reset role; set role service_role');
    for (const [table] of TABLES) await db.query(`select 1 from public.${table} limit 1`);
    // 복원을 REST(service_role)로 하지 않는 이유: upsert에 필요한 권한이 없다.
    await assert.rejects(db.query(`update public.question_answers set body = body`), /permission denied/);
    await assert.rejects(db.query(`insert into public.question_answer_likes (answer_id, device_id) values (gen_random_uuid(), gen_random_uuid())`), /permission denied/);
  } finally {
    await db.close();
  }
});
