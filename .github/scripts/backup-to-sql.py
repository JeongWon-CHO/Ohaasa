#!/usr/bin/env python3
"""복호화한 백업(backup/*.jsonl)을 복원용 SQL 파일로 바꾼다.

PostgREST(service_role)로 되돌리지 않는 이유:
  - service_role은 테이블마다 필요한 권한만 갖고 있다(답변 UPDATE · 좋아요 INSERT 등이 없다).
    복원을 위해 상시 권한을 넓히지 않는다.
  - REST로 넣으면 트리거가 돈다. 좋아요 수가 다시 더해지고, 신고가 새 moderation 이벤트를 만든다.

그래서 이 SQL은 테이블 소유자(SQL Editor의 기본 역할 postgres, 또는 psql)로 실행한다.
소유자는 GRANT · RLS와 무관하게 쓸 수 있고, 트리거를 트랜잭션 안에서 잠깐 끌 수 있다.

  python3 -I .github/scripts/backup-to-sql.py <backup 디렉터리> <출력 디렉터리>

출력(출력 디렉터리는 새 폴더여야 한다):
  NN_<table>.sql  테이블별 한 트랜잭션. 트리거 상태를 기록하고 끈 뒤 → PK 기준 upsert → 트리거마다
                  원래 상태로 되돌린다(꺼져 있던 웹훅은 꺼진 채로). 행을 지우지는 않는다.
                  부모가 없는 자식 행(부모를 뜬 뒤 생긴 쌍)은 건너뛴다.
  90_recount.sql  테이블 사이의 파생 상태를 다시 맞춘다 — 좋아요 · 신고 수, 처리 이력 → 차단 목록,
                  차단 작성자 숨김, 신고 임계값 숨김. 숨김 해제는 하지 않는다.
  99_verify.sql   위 정합성과 행 수를 확인한다.

백업은 한 시점의 스냅샷이 아니다(테이블을 차례로 뜬다). 테이블 사이에 맞물린 상태를 새로 만들면
90_recount.sql과 99_verify.sql에 같이 넣는다(→ .agents/notes/backup.md).

manifest와 파일이 어긋나거나(파일 누락 · 행 수 불일치 · manifest에 없는 파일) 필수 테이블이 빠졌거나
비어 있으면 SQL을 만들지 않는다.

절차와 주의는 .agents/notes/backup.md.
"""

import json
import os
import secrets
import sys

# 부모 → 자식 순서. 외래 키 때문에 이 순서로 실행한다.
# 값은 PK(= ON CONFLICT 대상). 새 테이블을 백업에 넣으면 여기에도 넣는다.
RESTORE_TABLES = [
    ("horoscopes", ["id"]),
    ("user_devices", ["id"]),
    ("notification_log", ["notification_type", "date", "scheduled_time"]),
    ("question_answers", ["id"]),
    ("question_answer_likes", ["answer_id", "device_id"]),
    ("question_answer_reports", ["answer_id", "device_id"]),
    ("question_answer_replies", ["id"]),
    ("question_answer_reply_likes", ["reply_id", "device_id"]),
    ("question_answer_reply_reports", ["reply_id", "device_id"]),
    ("gogo_horoscopes", ["date", "zodiac_sign"]),
    ("mezamashi_horoscopes", ["date", "zodiac_sign"]),
    ("community_bans", ["device_id"]),
    ("community_moderation_events", ["id"]),
]

# 2026-12-18 이전 백업에는 없던 테이블. 이것만 빠져 있어도 된다(경고만). 나머지는 반드시 있어야 한다.
OPTIONAL_TABLES = {"gogo_horoscopes", "mezamashi_horoscopes", "community_bans", "community_moderation_events"}
# 0행이면 백업이 잘못된 것이다(backup-tables.py의 MUST_HAVE_ROWS와 같다).
MUST_HAVE_ROWS = {"horoscopes", "user_devices"}

# 외래 키: 자식 테이블 → (자식 컬럼, 부모 테이블, 부모 컬럼). 백업은 테이블마다 뜬 시점이 달라서
# 부모를 뜬 뒤 생긴 부모 · 자식 쌍은 자식만 백업에 들어간다. 그런 행은 복원 시점에 부모가 없으면 건너뛴다.
PARENTS = {
    "question_answer_likes": ("answer_id", "question_answers", "id"),
    "question_answer_reports": ("answer_id", "question_answers", "id"),
    "question_answer_replies": ("answer_id", "question_answers", "id"),
    "question_answer_reply_likes": ("reply_id", "question_answer_replies", "id"),
    "question_answer_reply_reports": ("reply_id", "question_answer_replies", "id"),
}

# 생성 컬럼은 INSERT에 넣을 수 없다. 서버가 같은 식으로 다시 계산한다.
# 테이블별로 적는다 — community_moderation_events.author_hash는 같은 이름의 **일반** 컬럼이라 빼면 안 된다.
GENERATED_COLUMNS = {
    "question_answers": {"author_hash"},
    "question_answer_replies": {"author_hash"},
}

# SQL Editor가 한 문장에 받는 크기를 넘지 않게 나눈다.
CHUNK = 500

# 자동 숨김 임계값은 트리거 함수 본문의 상수를 그대로 읽는다(값을 여기 복제하지 않는다).
THRESHOLD = """(select substring(prosrc from 'hide_threshold constant int := (\\d+)')::int
     from pg_proc where oid = 'public.{fn}()'::regprocedure)"""
ANSWER_THRESHOLD = THRESHOLD.format(fn="sync_answer_report_count")
REPLY_THRESHOLD = THRESHOLD.format(fn="sync_reply_report_count")

RECOUNT_BODY = f"""\
-- 좋아요 · 신고 수를 실제 행 수로 맞춘다. 백업은 테이블마다 뜬 시점이 달라 그대로 두면 어긋날 수 있다.
update public.question_answers a
   set like_count = (select count(*) from public.question_answer_likes l where l.answer_id = a.id),
       report_count = (select count(*) from public.question_answer_reports r where r.answer_id = a.id);

update public.question_answer_replies p
   set like_count = (select count(*) from public.question_answer_reply_likes l where l.reply_id = p.id),
       report_count = (select count(*) from public.question_answer_reply_reports r where r.reply_id = p.id);

-- 처리 이력이 '차단(removed)'인데 차단 목록에 없는 작성자를 되살린다. 차단 목록을 뜬 뒤 · 처리 이력을
-- 뜨기 전에 관리자가 차단하면 생긴다(resolve_community_event는 차단 · 숨김 · removed를 한 번에 한다).
insert into public.community_bans (device_id, reason, banned_at)
select distinct on (author_device_id) author_device_id, coalesce(resolution_note, 'restored'), coalesce(resolved_at, now())
  from public.community_moderation_events
 where status = 'removed'
 order by author_device_id, resolved_at
on conflict (device_id) do nothing;

-- 차단된 작성자의 글은 신고 수와 무관하게 숨긴다(guard_community_content · resolve_community_event와 같은 규칙).
update public.question_answers set hidden_at = now()
 where hidden_at is null and device_id::text in (select device_id from public.community_bans);
update public.question_answer_replies set hidden_at = now()
 where hidden_at is null and device_id::text in (select device_id from public.community_bans);

-- 신고 수가 임계값에 닿았는데 숨겨지지 않은 글은 트리거와 같은 규칙으로 숨긴다.
-- 숨김 해제는 하지 않는다(트리거도 자동 복구하지 않는다).
update public.question_answers set hidden_at = now()
 where hidden_at is null and report_count >= {ANSWER_THRESHOLD};
update public.question_answer_replies set hidden_at = now()
 where hidden_at is null and report_count >= {REPLY_THRESHOLD};
"""

VERIFY_SQL = f"""\
-- 모든 행의 mismatch가 0이어야 한다. 단, rows_diff는 현재 행 수와 백업 행 수의 차이라
-- 전체 복원이면 0, 기존 DB에 덮어썼다면 백업 이후 생긴 행 수만큼 남는다(복원은 행을 지우지 않는다).
select 'answers.like_count' as check, count(*) as mismatch
  from public.question_answers a
 where like_count <> (select count(*) from public.question_answer_likes l where l.answer_id = a.id)
union all
select 'answers.report_count', count(*)
  from public.question_answers a
 where report_count <> (select count(*) from public.question_answer_reports r where r.answer_id = a.id)
union all
select 'replies.like_count', count(*)
  from public.question_answer_replies p
 where like_count <> (select count(*) from public.question_answer_reply_likes l where l.reply_id = p.id)
union all
select 'replies.report_count', count(*)
  from public.question_answer_replies p
 where report_count <> (select count(*) from public.question_answer_reply_reports r where r.reply_id = p.id)
union all
select 'hide_threshold.not_found', (case when {ANSWER_THRESHOLD} is null then 1 else 0 end)
                                 + (case when {REPLY_THRESHOLD} is null then 1 else 0 end)
union all
select 'answers.banned_author_visible', count(*)
  from public.question_answers where hidden_at is null and device_id::text in (select device_id from public.community_bans)
union all
select 'replies.banned_author_visible', count(*)
  from public.question_answer_replies where hidden_at is null and device_id::text in (select device_id from public.community_bans)
union all
select 'events.removed_author_not_banned', count(distinct author_device_id)
  from public.community_moderation_events e
 where status = 'removed' and not exists (select 1 from public.community_bans b where b.device_id = e.author_device_id)
union all
select 'answers.should_be_hidden', count(*)
  from public.question_answers where hidden_at is null and report_count >= {ANSWER_THRESHOLD}
union all
select 'replies.should_be_hidden', count(*)
  from public.question_answer_replies where hidden_at is null and report_count >= {REPLY_THRESHOLD}
{{row_counts}};
"""


def triggers_off(table: str) -> list:
    """사용자 트리거의 현재 상태를 기록하고 전부 끈다. 꺼져 있던 트리거(예: 비활성 웹훅)도 기록된다."""
    state = f"_restore_triggers_{table}"
    return [
        f"create temp table {state} on commit drop as\n"
        f"  select tgname::text as name, tgenabled as enabled from pg_trigger\n"
        f"   where tgrelid = 'public.{table}'::regclass and not tgisinternal;",
        f"alter table public.{quote_ident(table)} disable trigger user;",
    ]


def triggers_restore(table: str) -> list:
    """triggers_off가 기록한 상태로 트리거마다 되돌린다. `enable trigger user`로 일괄 켜지 않는다."""
    state = f"_restore_triggers_{table}"
    return [
        "do $trg$\ndeclare t record;\nbegin\n"
        f"  for t in select * from {state} loop\n"
        f"    execute format('alter table public.%I %s trigger %I', '{table}',\n"
        "      case t.enabled when 'D' then 'disable' when 'R' then 'enable replica'\n"
        "                     when 'A' then 'enable always' else 'enable' end, t.name);\n"
        "  end loop;\nend\n$trg$;",
    ]


def recount_sql() -> str:
    tables = ["question_answers", "question_answer_replies", "community_bans"]
    lines = ["begin;"]
    for t in tables:
        lines += triggers_off(t)
    lines.append(RECOUNT_BODY)
    for t in tables:
        lines += triggers_restore(t)
    lines += ["commit;", ""]
    return "\n".join(lines)


def quote_ident(name: str) -> str:
    return '"' + name.replace('"', '""') + '"'


def read_rows(path: str) -> list:
    with open(path, encoding="utf-8") as f:
        return [json.loads(line) for line in f if line.strip()]


def table_sql(table: str, pk: list, rows: list) -> str:
    parent = PARENTS.get(table)
    # 부모가 복원 시점 DB에 없는 자식 행은 넣지 않는다. FK 오류로 테이블 전체가 롤백되는 대신 그 행만 빠진다.
    orphan_filter = (
        f"\n where exists (select 1 from public.{quote_ident(parent[1])} p where p.{quote_ident(parent[2])} = x.{quote_ident(parent[0])})"
        if parent
        else ""
    )
    generated = GENERATED_COLUMNS.get(table, set())
    columns = sorted({k for row in rows for k in row} - generated)
    missing = [c for c in pk if c not in columns]
    if missing:
        raise SystemExit(f"{table}: 백업에 PK 컬럼이 없습니다: {', '.join(missing)}")

    cols = ", ".join(quote_ident(c) for c in columns)
    conflict = ", ".join(quote_ident(c) for c in pk)
    updates = [c for c in columns if c not in pk]
    on_conflict = (
        "do update set " + ", ".join(f"{quote_ident(c)} = excluded.{quote_ident(c)}" for c in updates)
        if updates
        else "do nothing"
    )
    target = f"public.{quote_ident(table)}"

    out = [
        f"-- {table}: {len(rows)} rows",
        "begin;",
        # 트리거(카운트 가산 · 신고 캡처 · 금칙어 검사)를 이 트랜잭션 동안만 끄고, 끝나면 트리거마다
        # 원래 상태로 되돌린다. 실패하면 롤백되어 꺼진 채로 남지 않는다.
        *triggers_off(table),
    ]
    for i in range(0, len(rows), CHUNK):
        payload = json.dumps(
            [{k: v for k, v in r.items() if k not in generated} for r in rows[i : i + CHUNK]],
            ensure_ascii=False,
        )
        tag = "r" + secrets.token_hex(8)
        while f"${tag}$" in payload:
            tag = "r" + secrets.token_hex(8)
        out.append(
            f"insert into {target} ({cols})\n"
            f"select {cols} from jsonb_populate_recordset(null::{target}, ${tag}${payload}${tag}$::jsonb) x{orphan_filter}\n"
            f"on conflict ({conflict}) {on_conflict};"
        )
    out += [*triggers_restore(table), "commit;", ""]
    return "\n".join(out)


def load_backup(src: str) -> dict:
    """manifest와 실제 파일이 정확히 맞는지 확인하고 테이블별 행을 돌려준다. 하나라도 어긋나면 멈춘다."""
    with open(os.path.join(src, "manifest.json"), encoding="utf-8") as f:
        manifest = json.load(f)
    tables, counts = manifest.get("tables"), manifest.get("counts")
    if not isinstance(tables, list) or not isinstance(counts, dict) or set(tables) != set(counts):
        raise SystemExit("manifest.json의 tables · counts가 맞지 않습니다.")

    known = {t for t, _ in RESTORE_TABLES}
    unknown = sorted(set(tables) - known)
    if unknown:
        raise SystemExit(f"RESTORE_TABLES에 없는 테이블이 백업에 있습니다: {', '.join(unknown)}")
    files = {f[: -len(".jsonl")] for f in os.listdir(src) if f.endswith(".jsonl")}
    stray = sorted(files - set(tables))
    if stray:
        raise SystemExit(f"manifest에 없는 파일이 있습니다: {', '.join(stray)}")

    data = {}
    for table in tables:
        path = os.path.join(src, f"{table}.jsonl")
        if not os.path.exists(path):
            raise SystemExit(f"{table}: manifest에는 있는데 파일이 없습니다 — 불완전한 백업입니다.")
        rows = read_rows(path)
        if len(rows) != counts[table]:
            raise SystemExit(f"{table}: manifest {counts[table]}행인데 파일은 {len(rows)}행입니다.")
        data[table] = rows

    # 예전 백업은 일부 테이블이 빠져 있다(2026-12-18 이전엔 gogo · mezamashi · community 운영 테이블 없음).
    absent = [t for t, _ in RESTORE_TABLES if t not in data]
    required = [t for t in absent if t not in OPTIONAL_TABLES]
    if required:
        raise SystemExit(f"필수 테이블이 백업에 없습니다: {', '.join(required)} — 불완전한 백업입니다.")
    if absent:
        print(f"  ! 이 백업에 없는 테이블(2026-12-18 이전 백업, 복원하지 않음): {', '.join(absent)}")
    empty = sorted(t for t in MUST_HAVE_ROWS if not data.get(t))
    if empty:
        raise SystemExit(f"비어 있으면 안 되는 테이블이 0행입니다: {', '.join(empty)}")
    return data


def main() -> None:
    if len(sys.argv) != 3:
        raise SystemExit("usage: backup-to-sql.py <backup 디렉터리> <출력 디렉터리>")
    src, dst = sys.argv[1], sys.argv[2]

    # 이전 실행의 SQL이 섞이면 지금 백업에 0행인 테이블에 옛 데이터가 들어간다. 빈 폴더만 받는다.
    if os.path.exists(dst) and (not os.path.isdir(dst) or os.listdir(dst)):
        raise SystemExit(f"출력 디렉터리가 비어 있지 않습니다: {dst} (새 폴더를 지정한다)")

    data = load_backup(src)
    os.makedirs(dst, exist_ok=True)
    row_counts = []
    kept_ids = {}  # 테이블 → 백업 안에서 부모가 있어 살아남는 행의 id(연쇄 고아 판정용)
    for n, (table, pk) in enumerate(RESTORE_TABLES, start=1):
        if table not in data:
            continue
        rows = data[table]
        expected = len(rows)
        parent = PARENTS.get(table)
        if parent and parent[1] in kept_ids:
            orphans = sum(1 for r in rows if r.get(parent[0]) not in kept_ids[parent[1]])
            if orphans:
                expected -= orphans
                print(f"  ! {table}: 부모가 백업에 없는 행 {orphans}개 — 복원 시점에도 부모가 없으면 건너뛴다")
            kept_ids[table] = {r.get("id") for r in rows if r.get(parent[0]) in kept_ids[parent[1]]}
        else:
            kept_ids[table] = {r.get("id") for r in rows}
        # 전체 복원이면 0이어야 한다(고아 행은 기대값에서 뺀다). 기존 DB에 덮어썼다면 정보용이다.
        row_counts.append(
            f"union all\nselect 'rows_diff.{table}', "
            f"abs((select count(*) from public.{quote_ident(table)}) - {expected})"
        )
        if not rows:
            continue
        name = f"{n:02d}_{table}.sql"
        with open(os.path.join(dst, name), "w", encoding="utf-8") as f:
            f.write(table_sql(table, pk, rows))
        print(f"  {name:<40} {len(rows):>6} rows")

    with open(os.path.join(dst, "90_recount.sql"), "w", encoding="utf-8") as f:
        f.write(recount_sql())
    with open(os.path.join(dst, "99_verify.sql"), "w", encoding="utf-8") as f:
        f.write(VERIFY_SQL.format(row_counts="\n".join(row_counts)))
    print(f"→ {dst}")


if __name__ == "__main__":
    main()
