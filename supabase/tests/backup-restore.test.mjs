// 전체 마이그레이션으로 만든 스키마에서 백업 → 복원 왕복을 검증한다. 운영 DB에는 접속하지 않는다.
// 보통은 backend/에서 `npm run supabase:test`로 돌린다. 직접 돌릴 때:
//
//   PGLITE_MODULE=<pglite>/dist/index.js PGLITE_PGCRYPTO=<pglite>/dist/contrib/pgcrypto.js \
//     node --test supabase/tests/backup-restore.test.mjs
//   (미설치면 임시 디렉터리에 `npm i @electric-sql/pglite` 후 두 경로를 넘긴다. python3 필요)
//
// 백업은 실제 .github/scripts/backup-tables.py로 뜬다. PostgREST 대신 PGlite를 읽는 작은 가짜 서버
// (select · order · Range 페이지네이션 · OpenAPI definitions만)를 띄운다. 실제 PostgREST의 JSON 표현
// 차이(타임스탬프 자릿수 등)까지 재현하지는 않는다.
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const { PGlite } = await import(process.env.PGLITE_MODULE ?? '@electric-sql/pglite');
const { pgcrypto } = await import(process.env.PGLITE_PGCRYPTO ?? '@electric-sql/pglite/contrib/pgcrypto');

const migrationsDir = fileURLToPath(new URL('../migrations/', import.meta.url));
const dumper = fileURLToPath(new URL('../../.github/scripts/backup-tables.py', import.meta.url));
const converter = fileURLToPath(new URL('../../.github/scripts/backup-to-sql.py', import.meta.url));

// backup-tables.py와 같은 테이블. 비교용 정렬은 PK.
const WICH = ['horoscope_sources', 'wich_horoscopes', 'daily_horoscope_sources', 'legacy_wich_dates'];
const TABLES = [
  ['horoscope_sources', 'source'],
  ['wich_horoscopes', 'date, zodiac_sign'],
  ['daily_horoscope_sources', 'date'],
  ['legacy_wich_dates', 'date'],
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
  ['community_moderation_events', 'id'],
  ['community_bans', 'device_id'],
];
// 답변을 지우면 cascade로 함께 사라지는 테이블. 부분 복원은 이 묶음 단위로 한다(→ backup.md).
const ANSWER_GROUP = [
  'question_answers', 'question_answer_likes', 'question_answer_reports',
  'question_answer_replies', 'question_answer_reply_likes', 'question_answer_reply_reports',
];

const device = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const run = promisify(execFile);

async function freshDb() {
  const db = new PGlite({ extensions: { pgcrypto } });
  // Supabase가 미리 만들어 두는 역할 · 스키마만 흉내 낸다.
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    grant usage on schema public to anon, authenticated, service_role;
    create schema extensions;
  `);
  for (const name of (await readdir(migrationsDir)).filter((f) => f.endsWith('.sql')).sort()) {
    await db.exec(await readFile(join(migrationsDir, name), 'utf8'));
  }
  // 운영의 비활성 웹훅(horoscope_notify)을 흉내 낸다. 켜진 채로 불리면 바로 드러나게 예외를 던진다.
  await db.exec(`
    create function public.fake_webhook() returns trigger language plpgsql as $$
    begin raise exception 'WEBHOOK_FIRED'; end $$;
    create trigger horoscope_notify after insert on public.horoscopes
      for each row execute function public.fake_webhook();
    alter table public.horoscopes disable trigger horoscope_notify;
  `);
  return db;
}

async function triggerStates(db) {
  return (await db.query(`
    select c.relname || '.' || t.tgname as name, t.tgenabled as enabled
      from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and not t.tgisinternal order by 1`)).rows;
}

// 실제 앱 경로(anon + 트리거)로 데이터를 만든다. 카운트와 moderation 이벤트는 트리거가 채운다.
async function seed(db) {
  // 1212행: backup-tables.py의 PAGE(500)와 backup-to-sql.py의 CHUNK(500)를 둘 다 넘긴다.
  await db.exec(`
    insert into horoscopes (date, zodiac_sign, zodiac_name, rank, advice, advice_ko)
    select date '2026-01-01' + d, z.sign, z.sign, z.rank, '良い日', '좋은 날'
      from generate_series(0, 100) d
     cross join unnest(array['aries','taurus','gemini','cancer','leo','virgo','libra','scorpio',
                             'sagittarius','capricorn','aquarius','pisces']) with ordinality z(sign, rank);
    insert into wich_horoscopes(date,zodiac_sign,zodiac_name,rank,advice,advice_ko,lucky_color,lucky_color_ko,lucky_item,lucky_item_ko,love_score,work_score,money_score)
    select '2026-12-20',zodiac_sign,zodiac_name,rank,advice,advice_ko,'白','흰색','本','책',3,4,5
    from horoscopes where date='2026-01-01';
    insert into daily_horoscope_sources(date,source) values ('2026-12-20','wich');
    insert into legacy_wich_dates(date) values ('2026-12-20');
    insert into gogo_horoscopes (date, zodiac_sign, zodiac_name, rank, advice, lucky_color, lucky_item,
                                 money_score, love_score, work_score, health_score)
      values ('2026-12-13', 'leo', 'しし座', 1, '最高', '赤', '傘', 5, 4, 3, 2);
    insert into mezamashi_horoscopes (date, zodiac_sign, zodiac_name, rank, advice, lucky_point, lucky_color)
      values ('2026-12-14', 'leo', 'しし座', 1, '最高', '朝', '青');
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

  // 운영자 처리 이력: 하나는 기각, 답변 작성자는 숨김 + 차단.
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

// PGlite를 읽는 최소한의 PostgREST 흉내.
// onFirstRead[table]: 그 테이블을 처음 읽기 직전에 한 번 실행한다(백업 도중의 운영 작업 재현).
// onFirstRead['table#n']: 그 테이블의 n번째 페이지를 읽기 직전에 실행한다(1부터).
async function fakePostgrest(db, onFirstRead = {}) {
  const pending = { ...onFirstRead };
  const reads = {};
  const tables = new Set(TABLES.map(([t]) => t));
  const ident = /^[a-z_]+$/;
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      const path = url.pathname.replace(/^\/rest\/v1\/?/, '');
      let body;
      if (path === '') {
        const cols = (await db.query(`select table_name, column_name from information_schema.columns where table_schema = 'public'`)).rows;
        const definitions = {};
        for (const { table_name, column_name } of cols) ((definitions[table_name] ??= { properties: {} }).properties[column_name] = {});
        body = { definitions };
      } else {
        if (!tables.has(path)) throw new Error(`unknown table ${path}`);
        reads[path] = (reads[path] ?? 0) + 1;
        for (const key of [path, `${path}#${reads[path]}`]) {
          if (pending[key]) {
            const hook = pending[key];
            delete pending[key];
            await hook();
          }
        }
        const order = (url.searchParams.get('order') ?? '').split(',');
        if (!order.every((c) => ident.test(c))) throw new Error('bad order');
        const [from, to] = (req.headers.range ?? '0-999').split('-').map(Number);
        body = (await db.query(`select to_jsonb(t) as row from public.${path} t order by ${order.join(', ')} offset ${from} limit ${to - from + 1}`)).rows.map((r) => r.row);
      }
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    } catch (error) {
      res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ code: 'TEST', message: String(error) }));
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)) };
}

// 실제 백업 스크립트로 뜬다. 결과는 dir/backup/{*.jsonl, manifest.json}.
async function dump(db, dir, onFirstRead) {
  const api = await fakePostgrest(db, onFirstRead);
  try {
    await run('python3', ['-I', dumper], {
      env: { ...process.env, SUPABASE_URL: api.url, SUPABASE_SERVICE_ROLE_KEY: 'test', OUTDIR: join(dir, 'backup') },
    });
  } finally {
    await api.close();
  }
  return join(dir, 'backup');
}

let outCount = 0;
function convert(backupDir, only, mode) {
  const outDir = join(backupDir, '..', `sql-${++outCount}`);
  const args = [...(only ? ['--only', only.join(',')] : []), ...(mode ? ['--mode', mode] : [])];
  execFileSync('python3', ['-I', converter, backupDir, outDir, ...args], { stdio: 'pipe' });
  return outDir;
}

const restoreSql = (sqlDir) => readFile(join(sqlDir, 'restore.sql'), 'utf8');

// restore.sql(트랜잭션 하나)을 실행하고 verify.sql 결과를 돌려준다.
async function apply(db, sqlDir) {
  await db.exec(await restoreSql(sqlDir));
  return (await db.query(await readFile(join(sqlDir, 'verify.sql'), 'utf8'))).rows;
}

const rejectsConvert = (src, args, pattern) =>
  assert.throws(() => execFileSync('python3', ['-I', converter, src, ...args], { stdio: 'pipe' }), (e) => pattern.test(String(e.stderr)));

// rows는 verify.sql(DB 전체 기준 보고). allow는 운영자 판단처럼 0이 아니어도 되는 항목.
function assertVerified(rows, { allowRowsDiff = false, allow = [] } = {}) {
  for (const row of rows) {
    if (allowRowsDiff && row.check.startsWith('rows_diff.')) continue;
    if (allow.includes(row.check)) continue;
    assert.equal(Number(row.mismatch), 0, row.check);
  }
}

async function withBackup(fn) {
  const source = await freshDb();
  const dir = await mkdtemp(join(tmpdir(), 'ohaasa-restore-'));
  try {
    const ids = await seed(source);
    const before = await snapshot(source);
    const backupDir = await dump(source, dir);
    await fn({ source, dir, backupDir, before, ids });
  } finally {
    await source.close();
    await rm(dir, { recursive: true, force: true });
  }
}

// 두 시점의 백업을 섞는다: base의 사본에 later의 일부 테이블 파일을 덮어쓴다(테이블마다 뜬 시점이 다른 상황).
async function mixBackup(dir, base, later, tables) {
  const mixed = join(dir, `mixed-${++outCount}`);
  execFileSync('cp', ['-R', base, mixed]);
  const manifest = JSON.parse(await readFile(join(mixed, 'manifest.json'), 'utf8'));
  const laterManifest = JSON.parse(await readFile(join(later, 'manifest.json'), 'utf8'));
  for (const table of tables) {
    execFileSync('cp', [join(later, `${table}.jsonl`), mixed]);
    manifest.counts[table] = laterManifest.counts[table];
  }
  await writeFile(join(mixed, 'manifest.json'), JSON.stringify(manifest));
  return mixed;
}

async function rewriteJsonl(backupDir, table, edit) {
  const path = join(backupDir, `${table}.jsonl`);
  const rows = (await readFile(path, 'utf8')).split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const next = edit(rows);
  await writeFile(path, next.map((r) => JSON.stringify(r) + '\n').join(''));
  const manifestPath = join(backupDir, 'manifest.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  manifest.counts[table] = next.length;
  await writeFile(manifestPath, JSON.stringify(manifest));
}

test('seed는 트리거 경로를 실제로 타고, 실제 백업 스크립트가 페이지를 넘겨 전부 뜬다', async () => {
  await withBackup(async ({ backupDir, before }) => {
    const a1 = before.question_answers.find((a) => a.body === '첫 답변');
    assert.equal(a1.like_count, 3);
    assert.equal(a1.report_count, 4);
    assert.ok(a1.hidden_at, '신고 4건이면 자동 숨김');
    assert.equal(before.community_moderation_events.length, 6); // 신고 4 + 답글 신고 1 + 차단 1
    assert.deepEqual(new Set(before.community_moderation_events.map((e) => e.status)), new Set(['dismissed', 'removed', 'pending']));
    const manifest = JSON.parse(await readFile(join(backupDir, 'manifest.json'), 'utf8'));
    assert.equal(manifest.counts.horoscopes, 1212);
    assert.equal(manifest.version, 3);
    assert.equal(manifest.tables.at(-1), 'community_bans', '차단 목록은 마지막에 뜬다');
    for (const [table] of TABLES) assert.equal(manifest.counts[table], before[table].length, table);
  });
});

test('빈 DB(전체 마이그레이션)에 복원하면 모든 테이블이 백업과 같고, 꺼져 있던 웹훅은 꺼진 채로 남는다', async () => {
  await withBackup(async ({ backupDir, before }) => {
    const target = await freshDb();
    try {
      const triggersBefore = await triggerStates(target);
      const sqlDir = convert(backupDir);
      assert.equal((await restoreSql(sqlDir)).split('insert into public."horoscopes"').length - 1, 3, '1212행은 500행 단위 3문장');
      assertVerified(await apply(target, sqlDir));
      const after = await snapshot(target);
      for (const [table] of TABLES) assert.deepEqual(after[table], before[table], table);
      assert.deepEqual(await triggerStates(target), triggersBefore);
      assert.equal(triggersBefore.find((t) => t.name === 'horoscopes.horoscope_notify').enabled, 'D');
    } finally {
      await target.close();
    }
  });
});

test('where 절 사고(삭제 · 수정) 뒤 overwrite로 덮어쓰면 백업 상태로 돌아가고 카운트 · 이벤트가 늘지 않는다', async () => {
  await withBackup(async ({ source, backupDir, before, ids }) => {
    const triggersBefore = await triggerStates(source);
    await source.query(`delete from question_answers where id = $1`, [ids.a1]); // likes · reports · replies cascade
    await source.query(`update question_answers set body = '망가짐', like_count = 99 where id = $1`, [ids.a2]);
    await source.exec(`update user_devices set notifications_enabled = false; delete from community_bans;
                       update community_moderation_events set status = 'pending', resolved_at = null, resolution_note = null;`);
    const devicesNow = (await snapshot(source)).user_devices;

    assertVerified(await apply(source, convert(backupDir, undefined, 'overwrite')));
    const after = await snapshot(source);
    for (const [table] of TABLES) {
      // user_devices는 overwrite에서도 남아 있는 행을 바꾸지 않는다(수신 여부를 되돌려 켜지 않는다) → 손으로 고친다.
      if (table === 'user_devices') assert.deepEqual(after[table], devicesNow, table);
      else assert.deepEqual(after[table], before[table], table);
    }
    assert.deepEqual(await triggerStates(source), triggersBefore);
  });
});

test('cascade 묶음: 답변만 --only로 지정하면 거절하고, 묶음 전체로 복원하면 돌아온다', async () => {
  await withBackup(async ({ source, dir, backupDir, before, ids }) => {
    await source.query(`delete from question_answers where id = $1`, [ids.a1]);
    rejectsConvert(backupDir, [join(dir, 'only-answers'), '--only', 'question_answers'], /cascade로 함께 사라지는 테이블이 빠졌습니다/);
    rejectsConvert(backupDir, [join(dir, 'only-replies'), '--only', 'question_answer_replies'], /question_answer_reply_likes, question_answer_reply_reports/);

    assertVerified(await apply(source, convert(backupDir, ANSWER_GROUP)), { allowRowsDiff: true });
    const after = await snapshot(source);
    for (const table of ANSWER_GROUP) assert.deepEqual(after[table], before[table], table);
  });
});

test('테이블마다 백업 시점이 달라도 집계 · 자동 숨김을 실제 행 수 기준으로 맞춘다', async () => {
  await withBackup(async ({ backupDir, before }) => {
    const a1 = before.question_answers.find((a) => a.body === '첫 답변');
    const r1 = before.question_answer_replies[0];
    // 답변 · 답글을 뜬 뒤 좋아요 1건, 답글 신고 2건(→ 3건, 임계값)이 더 들어온 상태를 흉내 낸다.
    await rewriteJsonl(backupDir, 'question_answer_likes', (rows) => [...rows, { answer_id: a1.id, device_id: device(99), created_at: '2026-12-18T00:00:00+00:00' }]);
    await rewriteJsonl(backupDir, 'question_answer_reply_reports', (rows) => [
      ...rows,
      { reply_id: r1.id, device_id: device(98), reason: 'spam', created_at: '2026-12-18T00:00:00+00:00' },
      { reply_id: r1.id, device_id: device(97), reason: 'spam', created_at: '2026-12-18T00:00:00+00:00' },
    ]);
    assert.equal(r1.hidden_at, null);

    const target = await freshDb();
    try {
      assertVerified(await apply(target, convert(backupDir)));
      assert.equal((await target.query(`select like_count from question_answers where id = $1`, [a1.id])).rows[0].like_count, 4);
      const reply = (await target.query(`select report_count, hidden_at from question_answer_replies where id = $1`, [r1.id])).rows[0];
      assert.equal(reply.report_count, 3);
      assert.ok(reply.hidden_at, '답글 임계값(3)에 닿으면 숨긴다');
      // 백업 시점 불일치로 생긴 행이라 moderation 이벤트는 만들지 않는다(트리거를 끈 채 넣는다).
      assert.equal((await target.query(`select count(*)::int n from community_moderation_events`)).rows[0].n, before.community_moderation_events.length);
    } finally {
      await target.close();
    }
  });
});

test('불완전한 백업 · 재사용한 출력 폴더는 SQL을 만들기 전에 거절한다', async () => {
  await withBackup(async ({ dir, backupDir }) => {
    const rejects = (src, out, pattern) => rejectsConvert(src, [out], pattern);

    // 출력 폴더에 이전 SQL이 남아 있다.
    const used = join(dir, 'used');
    await mkdir(used);
    await writeFile(join(used, 'restore.sql'), '-- 이전 백업');
    rejects(backupDir, used, /비어 있지 않습니다/);

    // manifest에 있는 파일이 없다.
    const broken = join(dir, 'broken');
    execFileSync('cp', ['-R', backupDir, broken]);
    await rm(join(broken, 'question_answer_reports.jsonl'));
    rejects(broken, join(dir, 'out-a'), /파일이 없습니다/);

    // 행 수가 다르다.
    execFileSync('cp', [join(backupDir, 'question_answer_reports.jsonl'), broken]);
    await writeFile(join(broken, 'user_devices.jsonl'), '');
    rejects(broken, join(dir, 'out-b'), /manifest 2행인데 파일은 0행/);

    // 필수 테이블이 manifest(tables · counts)와 파일에서 통째로 빠졌다 — 예전 백업처럼 보이게 해도 거절한다.
    const missingTable = join(dir, 'missing-table');
    execFileSync('cp', ['-R', backupDir, missingTable]);
    const m = JSON.parse(await readFile(join(missingTable, 'manifest.json'), 'utf8'));
    m.tables = m.tables.filter((t) => t !== 'horoscopes');
    delete m.counts.horoscopes;
    await writeFile(join(missingTable, 'manifest.json'), JSON.stringify(m));
    await rm(join(missingTable, 'horoscopes.jsonl'));
    rejects(missingTable, join(dir, 'out-d'), /필수 테이블이 백업에 없습니다: horoscopes/);

    // version 3 백업에서 운영 테이블 하나만 빠졌다 — 예전 백업으로 둔갑시키지 않는다.
    const dropTables = async (name, drop, { keepVersion }) => {
      const d = join(dir, name);
      execFileSync('cp', ['-R', backupDir, d]);
      const m = JSON.parse(await readFile(join(d, 'manifest.json'), 'utf8'));
      if (!keepVersion) {
        delete m.version;
        drop.push(...WICH);
      }
      for (const t of drop) {
        m.tables = m.tables.filter((x) => x !== t);
        delete m.counts[t];
        await rm(join(d, `${t}.jsonl`));
      }
      await writeFile(join(d, 'manifest.json'), JSON.stringify(m));
      return d;
    };
    rejects(await dropTables('broken-v3', ['wich_horoscopes'], { keepVersion: true }), join(dir, 'bad-v3'), /필수 테이블이 백업에 없습니다: wich_horoscopes/);
    rejects(await dropTables('v3-missing', ['community_bans'], { keepVersion: true }), join(dir, 'out-v3'), /필수 테이블이 백업에 없습니다: community_bans/);
    // version 없는 예전 백업이라도 네 테이블 중 일부만 없으면 거절한다.
    rejects(await dropTables('legacy-partial', ['community_bans', 'gogo_horoscopes'], { keepVersion: false }), join(dir, 'out-lp'), /불완전한 백업입니다/);
    // version 없는 예전 백업에서 네 테이블이 한꺼번에 없으면 통과한다.
    const legacy = await dropTables('legacy', ['gogo_horoscopes', 'mezamashi_horoscopes', 'community_bans', 'community_moderation_events'], { keepVersion: false });
    execFileSync('python3', ['-I', converter, legacy, join(dir, 'out-legacy')], { stdio: 'pipe' });

    const old = await dropTables('old13', [], { keepVersion: false });
    convert(old);
    const path = join(old, 'manifest.json');
    const manifest = JSON.parse(await readFile(path, 'utf8'));
    await writeFile(path, JSON.stringify({ ...manifest, version: 2 }));
    const target = await freshDb();
    try {
      assertVerified(await apply(target, convert(old)));
    } finally {
      await target.close();
    }

    // 비어 있으면 안 되는 테이블이 0행이다.
    const emptyCore = join(dir, 'empty-core');
    execFileSync('cp', ['-R', backupDir, emptyCore]);
    await rewriteJsonl(emptyCore, 'horoscopes', () => []);
    rejects(emptyCore, join(dir, 'out-f'), /0행입니다: horoscopes/);

    // manifest에 없는 파일이 끼어 있다.
    execFileSync('cp', [join(backupDir, 'user_devices.jsonl'), broken]);
    await writeFile(join(broken, 'old_table.jsonl'), '{}\n');
    rejects(broken, join(dir, 'out-c'), /manifest에 없는 파일/);
  });
});

test('0행 테이블은 INSERT 없이 건너뛰되 검증에는 남는다', async () => {
  await withBackup(async ({ backupDir }) => {
    await rewriteJsonl(backupDir, 'gogo_horoscopes', () => []);
    const sqlDir = convert(backupDir);
    assert.ok(!(await restoreSql(sqlDir)).includes('insert into public."gogo_horoscopes"'), 'gogo는 0행');
    assert.match(await readFile(join(sqlDir, 'verify.sql'), 'utf8'), /rows_diff\.gogo_horoscopes/);
  });
});

test('중간에 실패하면 복원 전체가 롤백되고(커밋 전엔 아무것도 보이지 않는다) 트리거 상태도 그대로다', async () => {
  await withBackup(async ({ source, backupDir, ids }) => {
    // 마지막 쪽 테이블(처리 이력)에 깨진 행을 넣는다. 앞 테이블(답변)은 이미 들어간 뒤에 실패한다.
    await rewriteJsonl(backupDir, 'community_moderation_events', (rows) => rows.map((r, i) => (i === 0 ? { ...r, source: 'invalid' } : r)));
    await source.query(`delete from question_answers where id = $1`, [ids.a1]);
    const before = await snapshot(source);
    const triggersBefore = await triggerStates(source);

    await assert.rejects(source.exec(await restoreSql(convert(backupDir))), /community_moderation_events_source_check/);
    await source.exec('rollback'); // SQL Editor · psql도 실패한 트랜잭션은 이렇게 끝난다

    assert.deepEqual(await snapshot(source), before, '답변 · 좋아요도 되돌아가지 않았다');
    assert.deepEqual(await triggerStates(source), triggersBefore);
  });
});

test('정합성 검사가 실패하면 커밋하지 않는다', async () => {
  await withBackup(async ({ backupDir }) => {
    const target = await freshDb();
    try {
      // 임계값을 읽을 수 없게 트리거 함수 본문 형식을 바꾼다 → hide_threshold.not_found.
      await target.exec(`create or replace function public.sync_reply_report_count() returns trigger language plpgsql security definer as $$
        begin return null; end $$;`);
      await assert.rejects(target.exec(await restoreSql(convert(backupDir))), /RESTORE_CHECK_FAILED:.*hide_threshold\.not_found=1/);
      await target.exec('rollback');
      assert.equal((await target.query(`select count(*)::int n from horoscopes`)).rows[0].n, 0);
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

test('백업 도중 차단: 답변을 뜬 뒤 차단되면 차단 목록 기준으로 숨긴다', async () => {
  await withBackup(async ({ source, dir, backupDir, ids }) => {
    // a2 작성자를 차단한다(차단 이벤트가 pending으로 있다). 답변 파일은 차단 전 것을 쓴다.
    const pending = (await source.query(`select id from community_moderation_events where target_id = $1`, [ids.a2])).rows[0].id;
    await source.query(`select resolve_community_event($1, 'remove_and_ban', '도배')`, [pending]);
    const later = await dump(source, join(dir, 'later'));
    const mixed = await mixBackup(dir, backupDir, later, ['community_bans', 'community_moderation_events']);
    const mixedAnswers = (await readFile(join(mixed, 'question_answers.jsonl'), 'utf8')).split('\n').filter(Boolean).map((l) => JSON.parse(l));
    assert.equal(mixedAnswers.find((a) => a.id === ids.a2).hidden_at, null, '전제: 답변 파일에서는 아직 안 숨겨짐');

    const target = await freshDb();
    try {
      assertVerified(await apply(target, convert(mixed)));
      assert.ok((await target.query(`select hidden_at from question_answers where id = $1`, [ids.a2])).rows[0].hidden_at, '차단 작성자 글은 숨김');
    } finally {
      await target.close();
    }
  });
});

test('백업 스크립트가 도는 도중 차단해도(답변을 뜬 뒤 · 처리 이력을 뜨기 직전) 복원하면 차단 · 숨김이 유지된다', async () => {
  const source = await freshDb();
  const dir = await mkdtemp(join(tmpdir(), 'ohaasa-restore-'));
  try {
    const { a2 } = await seed(source);
    const pending = (await source.query(`select id from community_moderation_events where target_id = $1`, [a2])).rows[0].id;
    // 답변을 뜬 뒤 · 처리 이력을 뜨기 직전에 운영자가 a2 작성자를 차단한다. 차단 목록을 처리 이력보다
    // 먼저 뜨면 이 차단이 백업에서 빠진다(→ backup-tables.py는 차단 목록을 마지막에 뜬다).
    const backupDir = await dump(source, dir, {
      community_moderation_events: () => source.query(`select resolve_community_event($1, 'remove_and_ban', '도배')`, [pending]),
    });
    const target = await freshDb();
    try {
      assertVerified(await apply(target, convert(backupDir)));
      const author = (await target.query(`select device_id::text d, hidden_at from question_answers where id = $1`, [a2])).rows[0];
      assert.ok(author.hidden_at, '답변 파일은 차단 전 것이지만 숨겨진다');
      assert.equal((await target.query(`select count(*)::int n from community_bans where device_id = $1`, [author.d])).rows[0].n, 1);
    } finally {
      await target.close();
    }
  } finally {
    await source.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('운영자가 해제한 차단은 복원 · 집계 보정으로 다시 걸리지 않는다', async () => {
  await withBackup(async ({ source, dir, ids }) => {
    // a1 작성자는 seed에서 차단됐다(처리 이력 removed). 운영자가 차단을 해제하고 글도 다시 보이게 한다.
    const author = (await source.query(`select device_id::text d from question_answers where id = $1`, [ids.a1])).rows[0].d;
    await source.query(`delete from community_bans where device_id = $1`, [author]);
    await source.exec(`alter table question_answer_reports disable trigger user;
                       delete from question_answer_reports; alter table question_answer_reports enable trigger user;`);
    await source.query(`update question_answers set hidden_at = null, report_count = 0 where id = $1`, [ids.a1]);
    const removed = (await source.query(`select count(*)::int n from community_moderation_events where status = 'removed' and author_device_id = $1`, [author])).rows[0].n;
    assert.ok(removed > 0, '전제: 처리 이력에는 removed가 남아 있다');
    const unbanned = await dump(source, join(dir, 'unbanned'));

    // (1) 해제 뒤의 백업으로 빈 DB에 전체 복원.
    const target = await freshDb();
    try {
      assertVerified(await apply(target, convert(unbanned)));
      assert.equal((await target.query(`select count(*)::int n from community_bans where device_id = $1`, [author])).rows[0].n, 0);
      assert.equal((await target.query(`select hidden_at from question_answers where id = $1`, [ids.a1])).rows[0].hidden_at, null);
    } finally {
      await target.close();
    }

    // (2) 운영 DB에 상관없는 테이블만 부분 복원해도 재차단 · 재숨김이 없다.
    assertVerified(await apply(source, convert(unbanned, ['question_answer_reply_likes'])), { allowRowsDiff: true });
    assert.equal((await source.query(`select count(*)::int n from community_bans`)).rows[0].n, 0);
    assert.equal((await source.query(`select hidden_at from question_answers where id = $1`, [ids.a1])).rows[0].hidden_at, null);
  });
});

test('부모가 복원 대상 DB에만 있으면 자식 행을 그 부모 밑에 넣는다', async () => {
  await withBackup(async ({ source, dir, backupDir }) => {
    await source.exec('set role anon');
    const late = (await source.query(`insert into question_answers (question_date, device_id, body) values ('2026-12-18', $1, '늦은 답변') returning id`, [device(60)])).rows[0].id;
    await source.query(`insert into question_answer_likes (answer_id, device_id) values ($1, $2)`, [late, device(61)]);
    await source.exec('reset role');
    const later = await dump(source, join(dir, 'later'));
    // 답변 파일에는 늦은 답변이 없고, 좋아요 파일에는 그 좋아요가 있다. 운영 DB에서 그 좋아요만 지워졌다.
    const mixed = await mixBackup(dir, backupDir, later, ['question_answer_likes']);
    await source.query(`delete from question_answer_likes where answer_id = $1`, [late]);

    assertVerified(await apply(source, convert(mixed, ['question_answer_likes'])), { allowRowsDiff: true });
    assert.equal((await source.query(`select like_count from question_answers where id = $1`, [late])).rows[0].like_count, 1);
  });
});

test('부모를 뜬 뒤 생긴 답변 · 좋아요: 부모 없는 자식 행만 건너뛰고 나머지는 복원한다', async () => {
  await withBackup(async ({ source, dir, backupDir, before }) => {
    await source.exec('set role anon');
    const late = (await source.query(`insert into question_answers (question_date, device_id, body) values ('2026-12-18', $1, '늦은 답변') returning id`, [device(50)])).rows[0].id;
    await source.query(`insert into question_answer_likes (answer_id, device_id) values ($1, $2)`, [late, device(51)]);
    const reply = (await source.query(`insert into question_answer_replies (answer_id, device_id, body) values ($1, $2, '늦은 답글') returning id`, [late, device(52)])).rows[0].id;
    await source.query(`insert into question_answer_reply_likes (reply_id, device_id) values ($1, $2)`, [reply, device(53)]);
    await source.exec('reset role');
    const later = await dump(source, join(dir, 'later'));
    // 답변은 이전 백업, 자식 테이블은 이후 백업 — 늦은 답변의 자식(좋아요 · 답글 · 답글 좋아요)이 고아가 된다.
    const mixed = await mixBackup(dir, backupDir, later, ['question_answer_likes', 'question_answer_replies', 'question_answer_reply_likes']);

    const target = await freshDb();
    try {
      assertVerified(await apply(target, convert(mixed)));
      const after = await snapshot(target);
      assert.deepEqual(after.question_answer_likes, before.question_answer_likes);
      assert.deepEqual(after.question_answer_replies, before.question_answer_replies);
      assert.deepEqual(after.question_answer_reply_likes, before.question_answer_reply_likes);
    } finally {
      await target.close();
    }
  });
});

test('REPLICA · ALWAYS 트리거 상태도 복원 후 그대로다', async () => {
  await withBackup(async ({ backupDir }) => {
    const target = await freshDb();
    try {
      await target.exec(`alter table question_answer_likes enable always trigger trg_answer_like_count;
                         alter table question_answers enable replica trigger community_answer_guard;`);
      const states = await triggerStates(target);
      assert.equal(states.find((t) => t.name === 'question_answer_likes.trg_answer_like_count').enabled, 'A');
      assert.equal(states.find((t) => t.name === 'question_answers.community_answer_guard').enabled, 'R');
      await apply(target, convert(backupDir));
      assert.deepEqual(await triggerStates(target), states);
    } finally {
      await target.close();
    }
  });
});

test('관리 상태는 복원으로 약해지지 않는다: 백업 이후 숨긴 글 · 처리한 신고 · 보낸 알림이 그대로다', async () => {
  for (const mode of ['missing', 'overwrite']) {
    await withBackup(async ({ source, backupDir, ids }) => {
      // 백업 이후 운영자가 a2를 숨기고, 대기 중이던 처리 이력을 기각하고, 알림 발송을 기록한다.
      await source.query(`update question_answers set hidden_at = '2026-12-19T00:00:00Z' where id = $1`, [ids.a2]);
      const pending = (await source.query(`select id from community_moderation_events where status = 'pending' limit 1`)).rows[0].id;
      await source.query(`select resolve_community_event($1, 'dismiss', '검토 완료')`, [pending]);
      await source.exec(`update community_moderation_events set notified_at = '2026-12-19T01:00:00Z'`);
      await source.query(`update community_bans set reason = '사유 갱신'`);

      assertVerified(await apply(source, convert(backupDir, undefined, mode)), { allowRowsDiff: true });
      assert.ok((await source.query(`select hidden_at from question_answers where id = $1`, [ids.a2])).rows[0].hidden_at, `${mode}: 숨김 유지`);
      const event = (await source.query(`select status, resolution_note from community_moderation_events where id = $1`, [pending])).rows[0];
      assert.deepEqual(event, { status: 'dismissed', resolution_note: '검토 완료' }, `${mode}: 처리 상태 유지`);
      assert.equal((await source.query(`select count(*)::int n from community_moderation_events where notified_at is null`)).rows[0].n, 0, `${mode}: 알림 재발송 없음`);
      assert.equal((await source.query(`select reason from community_bans`)).rows[0].reason, '사유 갱신', `${mode}: 차단 행 유지`);
    });
  }
});

test('부분 복원은 범위 밖을 건드리지 않는다: 운세만 복원해도 운영자가 다시 공개한 글은 그대로다', async () => {
  await withBackup(async ({ source, dir, ids }) => {
    // a2에 신고 4건 → 자동 숨김. 운영자가 검토 후 신고는 남겨 둔 채 다시 공개한다.
    await source.exec('set role anon');
    for (const n of [70, 71, 72, 73]) await source.query(`insert into question_answer_reports (answer_id, device_id, reason) values ($1, $2, 'other')`, [ids.a2, device(n)]);
    await source.exec('reset role');
    await source.query(`update question_answers set hidden_at = null where id = $1`, [ids.a2]);
    const backupDir = await dump(source, join(dir, 'reviewed'));
    await source.exec(`delete from horoscopes where date >= '2026-03-01'`);

    // verify.sql(전체 보고)에는 운영자가 다시 공개한 a2가 잡히는 게 맞다. restore.sql은 범위 밖이라 막지 않는다.
    const reviewed = { allowRowsDiff: true, allow: ['answers.over_threshold_visible'] };
    assertVerified(await apply(source, convert(backupDir, ['horoscopes'])), reviewed);
    assert.equal((await source.query(`select count(*)::int n from horoscopes`)).rows[0].n, 1212);
    assert.equal((await source.query(`select hidden_at from question_answers where id = $1`, [ids.a2])).rows[0].hidden_at, null);

    // 전체 복원(missing)이라도 남아 있던 글은 건드리지 않는다.
    assertVerified(await apply(source, convert(backupDir)), reviewed);
    assert.equal((await source.query(`select hidden_at from question_answers where id = $1`, [ids.a2])).rows[0].hidden_at, null);
  });
});

test('빈 선택은 거절한다', async () => {
  await withBackup(async ({ dir, backupDir }) => {
    rejectsConvert(backupDir, [join(dir, 'empty-only'), '--only', ','], /--only가 비어 있습니다/);
    await rewriteJsonl(backupDir, 'gogo_horoscopes', () => []);
    rejectsConvert(backupDir, [join(dir, 'zero-rows'), '--only', 'gogo_horoscopes'], /복원할 행이 없습니다/);
  });
});

test('missing 모드는 남아 있는 행을 건드리지 않고, 다른 UNIQUE와 충돌하는 행은 건너뛴다', async () => {
  await withBackup(async ({ source, backupDir }) => {
    // 백업 이후: 기기 1은 푸시 토큰이 바뀌었고, 기기 2는 지워졌다가 새 id로 다시 등록됐다.
    await source.query(`update user_devices set push_token = 'ExponentPushToken[new]' where device_id = $1`, [device(1)]);
    await source.query(`delete from user_devices where device_id = $1`, [device(2)]);
    await source.query(`insert into user_devices (device_id, zodiac_sign) values ($1, 'pisces')`, [device(2)]);
    await source.query(`delete from horoscopes where date = '2026-01-01'`);

    assertVerified(await apply(source, convert(backupDir)), { allowRowsDiff: true });
    const devices = (await source.query(`select device_id, push_token, zodiac_sign from user_devices order by device_id`)).rows;
    assert.deepEqual(devices, [
      { device_id: device(1), push_token: 'ExponentPushToken[new]', zodiac_sign: 'leo' },
      { device_id: device(2), push_token: null, zodiac_sign: 'pisces' },
    ]);
    assert.equal((await source.query(`select count(*)::int n from horoscopes`)).rows[0].n, 1212, '지워진 행은 되살린다');
  });
});

async function summary(db) {
  const rows = (await db.query(`select item, sum(backup_rows)::int b, sum(written)::int w from _restore_summary group by item`)).rows;
  return Object.fromEntries(rows.map((r) => [r.item, { backup: r.b, written: r.w }]));
}

test('overwrite는 알림 발송 기록 · 기기 상태(수신 거부 · 발송 상태)를 되돌리지 않는다', async () => {
  const source = await freshDb();
  const dir = await mkdtemp(join(tmpdir(), 'ohaasa-restore-'));
  try {
    await seed(source);
    // 07:30 백업 시점: 06:30 배치가 아직 발송 중이었다.
    await source.exec(`update notification_log set status = 'running', finished_at = null where scheduled_time = '06:30'`);
    const backupDir = await dump(source, dir);
    // 백업 이후: 배치가 끝나고, 기기 1이 발송 기록을 받고, 기기 2는 수신을 껐다.
    await source.exec(`update notification_log set status = 'succeeded', finished_at = now(), succeeded_count = 1 where scheduled_time = '06:30'`);
    await source.query(`update user_devices set notification_state = '{"daily_horoscope":{"last_sent_at":"2026-12-19T06:30:00+09:00"}}' where device_id = $1`, [device(1)]);
    await source.query(`update user_devices set notifications_enabled = false where device_id = $1`, [device(2)]);
    const now = await snapshot(source);

    assertVerified(await apply(source, convert(backupDir, undefined, 'overwrite')), { allowRowsDiff: true });
    const after = await snapshot(source);
    assert.deepEqual(after.notification_log, now.notification_log, '끝난 배치가 발송 중으로 돌아가지 않는다');
    assert.deepEqual(after.user_devices, now.user_devices, '수신 거부 · 발송 상태 유지');
    const result = await summary(source);
    assert.deepEqual(result.notification_log, { backup: 2, written: 0 });
    assert.deepEqual(result.user_devices, { backup: 2, written: 0 });
  } finally {
    await source.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('결과표: 테이블별로 쓴 행 · 건너뛴 행과, 신고를 되살려 임계값을 넘긴 기존 글을 알려준다', async () => {
  await withBackup(async ({ source, dir, ids }) => {
    await source.exec('set role anon');
    for (const n of [80, 81, 82, 83]) await source.query(`insert into question_answer_reports (answer_id, device_id, reason) values ($1, $2, 'other')`, [ids.a2, device(n)]);
    await source.exec('reset role');
    await source.query(`update question_answers set hidden_at = null where id = $1`, [ids.a2]); // 운영자가 다시 공개
    const backupDir = await dump(source, join(dir, 'with-reports'));
    // 신고가 지워졌다 → 되살리면 a2(공개 중)가 다시 임계값을 넘는다.
    await source.query(`delete from question_answer_reports where answer_id = $1`, [ids.a2]);
    await source.query(`update question_answers set report_count = 0 where id = $1`, [ids.a2]);

    await apply(source, convert(backupDir, ANSWER_GROUP));
    const result = await summary(source);
    assert.deepEqual(result.question_answer_reports, { backup: 8, written: 4 }, '없던 4건만 썼다');
    assert.deepEqual(result.question_answers, { backup: 2, written: 0 }, 'missing: 남아 있는 답변은 건너뜀');
    assert.equal(result['주의: 이번 복원이 건드린 기존 답변 중 신고 임계값 이상인데 공개 중'].written, 1);
    assert.equal((await source.query(`select hidden_at from question_answers where id = $1`, [ids.a2])).rows[0].hidden_at, null, '숨기지는 않는다');
  });
});

test('집계 보정은 범위 밖 글을 건드리지 않는다', async () => {
  await withBackup(async ({ source, backupDir, ids }) => {
    // 범위 밖 글의 좋아요 수를 일부러 틀리게 둔다. 운세만 복원한 뒤에도 그대로여야 한다.
    await source.query(`update question_answers set like_count = 42 where id = $1`, [ids.a2]);
    await source.query(`delete from horoscopes where date = '2026-01-01'`);
    await apply(source, convert(backupDir, ['horoscopes']));
    assert.equal((await source.query(`select like_count from question_answers where id = $1`, [ids.a2])).rows[0].like_count, 42);
  });
});

test('보존 기간(처리 후 90일)이 지난 처리 이력은 되살리지 않는다', async () => {
  await withBackup(async ({ source, dir, ids }) => {
    await source.exec(`update community_moderation_events set resolved_at = now() - interval '100 days' where status <> 'pending'`);
    const expired = (await source.query(`select count(*)::int n from community_moderation_events where status <> 'pending'`)).rows[0].n;
    assert.ok(expired > 0);
    const backupDir = await dump(source, join(dir, 'aged'));
    await source.exec(`delete from community_moderation_events where status <> 'pending'`); // 정리 워크플로가 지웠다

    await apply(source, convert(backupDir, ['community_moderation_events']));
    assert.equal((await source.query(`select count(*)::int n from community_moderation_events where status <> 'pending'`)).rows[0].n, 0);
    assert.deepEqual((await summary(source)).community_moderation_events.written, 0);

    // 빈 DB 전체 복원에서는 보존 기간으로 뺀 행을 기대값에서 빼므로 rows_diff가 0이다.
    const target = await freshDb();
    try {
      assertVerified(await apply(target, convert(backupDir)));
    } finally {
      await target.close();
    }
  });
});

test('보존 기간 판정은 정리 작업과 같다: resolved_at이 비어 있는 처리 이력은 넣는다', async () => {
  await withBackup(async ({ backupDir, before }) => {
    const resolved = before.community_moderation_events.filter((e) => e.status !== 'pending').length;
    assert.ok(resolved > 0);
    await rewriteJsonl(backupDir, 'community_moderation_events', (rows) => rows.map((r) => (r.status !== 'pending' ? { ...r, resolved_at: null } : r)));
    const target = await freshDb();
    try {
      assertVerified(await apply(target, convert(backupDir)));
      assert.equal((await target.query(`select count(*)::int n from community_moderation_events where status <> 'pending'`)).rows[0].n, resolved);
    } finally {
      await target.close();
    }
  });
});

test('덤프 도중 앞쪽에 행이 들어와 페이지 경계 행이 두 번 담겨도 하나로 합쳐 복원한다', async () => {
  for (const mode of ['missing', 'overwrite']) {
    const source = await freshDb();
    const dir = await mkdtemp(join(tmpdir(), 'ohaasa-restore-'));
    try {
      await seed(source);
      // 첫 페이지(0~499)를 읽은 뒤, id 정렬상 맨 앞에 오는 행을 넣는다 → 두 번째 페이지가 한 칸 밀려 499번째 행이 또 담긴다.
      const backupDir = await dump(source, dir, {
        'horoscopes#2': () => source.exec(`insert into horoscopes (id, date, zodiac_name, zodiac_sign, rank, advice)
                                           values ('00000000-0000-4000-8000-000000000000', '2025-12-31', 'しし座', 'leo', 1, '前日')`),
      });
      const ids = (await readFile(join(backupDir, 'horoscopes.jsonl'), 'utf8')).split('\n').filter(Boolean).map((l) => JSON.parse(l).id);
      assert.equal(ids.length - new Set(ids).size, 1, '전제: 경계 행 하나가 중복으로 담겼다');

      const target = await freshDb();
      try {
        assertVerified(await apply(target, convert(backupDir, undefined, mode)));
        assert.deepEqual(await summary(target).then((r) => r.horoscopes), { backup: 1212, written: 1212 });
      } finally {
        await target.close();
      }
    } finally {
      await source.close();
      await rm(dir, { recursive: true, force: true });
    }
  }
});

test('WICH 설정은 missing에서 유지하고 overwrite에서 복구하며 고정된 운세를 보호한다', async () => {
  await withBackup(async ({ source, dir }) => {
    await source.exec("update horoscope_sources set enabled=true where source='wich'");
    const backup = await dump(source, join(dir, 'enabled'));
    const target = await freshDb();
    try {
      const enabled = async () => (await target.query("select enabled from horoscope_sources where source='wich'")).rows[0].enabled;
      await apply(target, convert(backup));
      assert.equal(await enabled(), false);
      await apply(target, convert(backup, WICH, 'overwrite'));
      assert.equal(await enabled(), true);
      await apply(target, convert(backup, WICH));
      await target.exec("delete from wich_horoscopes");
      for (const [view, label] of [['resolved_horoscopes_v2', 'wich'], ['resolved_horoscopes', 'gogo']]) {
        const rows = (await target.query(`select source from ${view} where date='2026-12-20'`)).rows;
        assert.deepEqual(rows, Array(12).fill({ source: label }));
      }
    } finally {
      await target.close();
    }
  });
});

test('WICH 테이블이 일부 또는 전부 누락되면 백업을 거부한다', async () => {
  await withBackup(async ({ source, dir }) => {
    await source.exec('alter table legacy_wich_dates rename to hidden_dates');
    await assert.rejects(dump(source, join(dir, 'partial')), /백업 테이블 누락/);
    for (const table of WICH.slice(0, 3)) await source.exec(`alter table ${table} rename to hidden_${table}`);
    await assert.rejects(dump(source, join(dir, 'old')), /백업 테이블 누락/);
  });
});

test('WICH 순위 충돌은 missing에서 건너뛰고 overwrite에서 순위 교환까지 복구한다', async () => {
  await withBackup(async ({ source, before, backupDir }) => {
    await source.exec(`delete from daily_horoscope_sources;
      delete from wich_horoscopes where rank=2;
      update wich_horoscopes set rank=2 where rank=1;`);
    await apply(source, convert(backupDir, ['wich_horoscopes']));
    assert.deepEqual(await summary(source).then(r => r.wich_horoscopes), { backup: 12, written: 0 });
    const second = before.wich_horoscopes.find(row => row.rank === 2);
    await source.query('insert into wich_horoscopes select * from jsonb_populate_record(null::wich_horoscopes, $1::jsonb)',
      [JSON.stringify({ ...second, rank: 1 })]);
    await apply(source, convert(backupDir, ['wich_horoscopes'], 'overwrite'));
    assert.deepEqual((await snapshot(source)).wich_horoscopes, before.wich_horoscopes);
  });
});

test('불완전한 운세에 출처를 고정하면 전체 및 고정 이력 단독 복원 모두 롤백한다', async () => {
  await withBackup(async ({ source, backupDir }) => {
    await source.exec(`delete from daily_horoscope_sources;
      delete from legacy_wich_dates;
      delete from wich_horoscopes where rank=2;
      update wich_horoscopes set rank=2 where rank=1;`);
    const before = await snapshot(source);
    const triggers = await triggerStates(source);
    for (const only of [undefined, ['daily_horoscope_sources']]) {
      await assert.rejects(source.exec(await restoreSql(convert(backupDir, only))), /RESTORE_CHECK_FAILED: pinned_horoscope/);
      await source.exec('rollback');
      assert.deepEqual(await snapshot(source), before);
      assert.deepEqual(await triggerStates(source), triggers);
    }
  });
});

test('overwrite 후 WICH 순위 중복이 남으면 데이터와 트리거 변경을 롤백한다', async () => {
  await withBackup(async ({ source, backupDir, before }) => {
    const triggers = await triggerStates(source);
    await rewriteJsonl(backupDir, 'wich_horoscopes', rows => rows.map(row => ({ ...row, rank: 1 })));
    await assert.rejects(source.exec(await restoreSql(convert(backupDir, WICH, 'overwrite'))), /duplicate key/);
    await source.exec('rollback');
    assert.deepEqual(await snapshot(source), before);
    assert.deepEqual(await triggerStates(source), triggers);
  });
});
