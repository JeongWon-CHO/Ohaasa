#!/usr/bin/env python3
"""복호화한 백업(backup/*.jsonl)을 복원용 SQL로 바꾼다.

  python3 -I .github/scripts/backup-to-sql.py <backup 디렉터리> <출력 디렉터리> [--only 테이블,테이블]

출력(출력 디렉터리는 새 폴더여야 한다):
  restore.sql  **트랜잭션 하나.** 트리거 상태 기록 · 끄기 → 테이블별 PK upsert → 파생 상태 맞추기 →
               트리거를 원래 상태로 → 정합성 검사(어긋나면 예외 → 전부 롤백) → commit.
               커밋 전에는 다른 세션에 아무것도 보이지 않으므로 복원 도중 노출 공백이 없다.
  verify.sql   같은 정합성 검사를 결과표로 보여준다(언제든 다시 실행해도 된다).

PostgREST(service_role)로 되돌리지 않는 이유:
  - service_role은 최소 권한이라 upsert가 막힌다(답변 UPDATE · 좋아요 INSERT 등이 없다).
  - REST로 넣으면 트리거가 돈다. 좋아요 수가 다시 더해지고, 신고가 새 moderation 이벤트를 만든다.
그래서 테이블 소유자(postgres)로 실행한다. 소유자는 GRANT · RLS와 무관하고 트리거를 잠깐 끌 수 있다.

백업은 한 시점의 스냅샷이 아니다(테이블을 차례로 뜬다). 테이블 사이에 맞물린 상태를 새로 만들면
RECONCILE_SQL과 CHECKS에 같이 넣는다(→ .agents/notes/backup.md).
"""

import json
import os
import secrets
import sys

# 부모 → 자식 순서(FK). 값은 PK(= ON CONFLICT 대상). 새 테이블을 백업에 넣으면 여기에도 넣는다.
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
    ("community_moderation_events", ["id"]),
    ("community_bans", ["device_id"]),
]

# manifest version이 없는 예전 백업(2026-12-18 이전)에는 이 네 테이블이 **한꺼번에** 없었다.
# version 2 이상이면 13개가 전부 있어야 한다.
LEGACY_MISSING = {"gogo_horoscopes", "mezamashi_horoscopes", "community_bans", "community_moderation_events"}
MUST_HAVE_ROWS = {"horoscopes", "user_devices"}

# 외래 키: 자식 → (자식 컬럼, 부모 테이블, 부모 컬럼). 모두 on delete cascade.
PARENTS = {
    "question_answer_likes": ("answer_id", "question_answers", "id"),
    "question_answer_reports": ("answer_id", "question_answers", "id"),
    "question_answer_replies": ("answer_id", "question_answers", "id"),
    "question_answer_reply_likes": ("reply_id", "question_answer_replies", "id"),
    "question_answer_reply_reports": ("reply_id", "question_answer_replies", "id"),
}

# 생성 컬럼은 INSERT에 넣을 수 없다. 테이블별로 적는다 —
# community_moderation_events.author_hash는 같은 이름의 **일반** 컬럼이라 빼면 안 된다.
GENERATED_COLUMNS = {
    "question_answers": {"author_hash"},
    "question_answer_replies": {"author_hash"},
}

# SQL 문장 하나에 넣는 행 수.
CHUNK = 500

# 자동 숨김 임계값은 트리거 함수 본문의 상수를 그대로 읽는다(값을 여기 복제하지 않는다).
THRESHOLD = """(select substring(prosrc from 'hide_threshold constant int := (\\d+)')::int
     from pg_proc where oid = 'public.{fn}()'::regprocedure)"""
ANSWER_THRESHOLD = THRESHOLD.format(fn="sync_answer_report_count")
REPLY_THRESHOLD = THRESHOLD.format(fn="sync_reply_report_count")

# 테이블 사이에 맞물린 파생 상태를 맞춘다. 숨김 해제 · 차단 추가는 하지 않는다.
#   차단 여부의 근거는 community_bans 하나다. 백업은 이 테이블을 마지막에 뜨므로 차단 · 해제가 가장
#   늦게 반영돼 있다. 처리 이력(removed)으로 차단을 되살리지 않는다 — 운영자가 해제한 차단이 살아난다.
RECONCILE_SQL = f"""\
update public.question_answers a
   set like_count = (select count(*) from public.question_answer_likes l where l.answer_id = a.id),
       report_count = (select count(*) from public.question_answer_reports r where r.answer_id = a.id);
update public.question_answer_replies p
   set like_count = (select count(*) from public.question_answer_reply_likes l where l.reply_id = p.id),
       report_count = (select count(*) from public.question_answer_reply_reports r where r.reply_id = p.id);

-- 차단된 작성자의 글은 숨긴다(guard_community_content · resolve_community_event와 같은 규칙).
update public.question_answers set hidden_at = now()
 where hidden_at is null and device_id::text in (select device_id from public.community_bans);
update public.question_answer_replies set hidden_at = now()
 where hidden_at is null and device_id::text in (select device_id from public.community_bans);

-- 신고 수가 임계값에 닿았는데 숨겨지지 않은 글을 숨긴다(트리거와 같은 규칙).
update public.question_answers set hidden_at = now()
 where hidden_at is null and report_count >= {ANSWER_THRESHOLD};
update public.question_answer_replies set hidden_at = now()
 where hidden_at is null and report_count >= {REPLY_THRESHOLD};
"""

# (이름, 어긋난 행 수를 세는 SQL). 전부 0이어야 한다. restore.sql은 하나라도 0이 아니면 롤백한다.
CHECKS = [
    ("answers.like_count", "select count(*) from public.question_answers a where like_count <> (select count(*) from public.question_answer_likes l where l.answer_id = a.id)"),
    ("answers.report_count", "select count(*) from public.question_answers a where report_count <> (select count(*) from public.question_answer_reports r where r.answer_id = a.id)"),
    ("replies.like_count", "select count(*) from public.question_answer_replies p where like_count <> (select count(*) from public.question_answer_reply_likes l where l.reply_id = p.id)"),
    ("replies.report_count", "select count(*) from public.question_answer_replies p where report_count <> (select count(*) from public.question_answer_reply_reports r where r.reply_id = p.id)"),
    ("answers.banned_author_visible", "select count(*) from public.question_answers where hidden_at is null and device_id::text in (select device_id from public.community_bans)"),
    ("replies.banned_author_visible", "select count(*) from public.question_answer_replies where hidden_at is null and device_id::text in (select device_id from public.community_bans)"),
    ("hide_threshold.not_found", f"select (case when {ANSWER_THRESHOLD} is null then 1 else 0 end) + (case when {REPLY_THRESHOLD} is null then 1 else 0 end)"),
    ("answers.should_be_hidden", f"select count(*) from public.question_answers where hidden_at is null and report_count >= {ANSWER_THRESHOLD}"),
    ("replies.should_be_hidden", f"select count(*) from public.question_answer_replies where hidden_at is null and report_count >= {REPLY_THRESHOLD}"),
]

# 파생 상태를 고칠 때 건드리는 테이블. 이 테이블들의 트리거도 복원 동안 꺼 둔다.
RECONCILE_TABLES = ["question_answers", "question_answer_replies"]


def quote_ident(name: str) -> str:
    return '"' + name.replace('"', '""') + '"'


def read_rows(path: str) -> list:
    with open(path, encoding="utf-8") as f:
        return [json.loads(line) for line in f if line.strip()]


def triggers_off(table: str) -> list:
    """사용자 트리거의 현재 상태(O · D · R · A)를 기록하고 전부 끈다."""
    return [
        f"create temp table _restore_triggers_{table} on commit drop as\n"
        f"  select tgname::text as name, tgenabled as enabled from pg_trigger\n"
        f"   where tgrelid = 'public.{table}'::regclass and not tgisinternal;",
        f"alter table public.{quote_ident(table)} disable trigger user;",
    ]


def triggers_restore(table: str) -> list:
    """기록한 상태로 트리거마다 되돌린다. `enable trigger user`로 일괄 켜면 꺼 둔 웹훅이 살아난다."""
    return [
        "do $trg$\ndeclare t record;\nbegin\n"
        f"  for t in select * from _restore_triggers_{table} loop\n"
        f"    execute format('alter table public.%I %s trigger %I', '{table}',\n"
        "      case t.enabled when 'D' then 'disable' when 'R' then 'enable replica'\n"
        "                     when 'A' then 'enable always' else 'enable' end, t.name);\n"
        "  end loop;\nend\n$trg$;",
    ]


def upsert_sql(table: str, pk: list, rows: list) -> list:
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
    # 부모가 복원 시점 DB에 없는 자식 행은 넣지 않는다(부모를 뜬 뒤 생긴 쌍은 자식만 백업에 들어간다).
    # 같은 트랜잭션에서 먼저 넣은 부모와, 복원 대상 DB에 원래 있던 부모를 모두 본다.
    parent = PARENTS.get(table)
    orphan_filter = (
        f"\n where exists (select 1 from public.{quote_ident(parent[1])} p where p.{quote_ident(parent[2])} = x.{quote_ident(parent[0])})"
        if parent
        else ""
    )

    out = [f"-- {table}: {len(rows)} rows"]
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
    return out


def assert_sql() -> str:
    lines = ["do $chk$\ndeclare n bigint; bad text := '';\nbegin"]
    for name, query in CHECKS:
        lines.append(f"  execute $q${query}$q$ into n;\n  if n <> 0 then bad := bad || ' {name}=' || n; end if;")
    lines.append("  if bad <> '' then raise exception 'RESTORE_CHECK_FAILED:%', bad; end if;\nend\n$chk$;")
    return "\n".join(lines)


def verify_sql(row_diffs: list) -> str:
    parts = [f"select '{name}' as check, ({query}) as mismatch" for name, query in CHECKS]
    parts += [
        f"select 'rows_diff.{table}', abs((select count(*) from public.{quote_ident(table)}) - {expected})"
        for table, expected in row_diffs
    ]
    return (
        "-- 집계 · 숨김 항목은 0이어야 한다(restore.sql이 이미 강제한다).\n"
        "-- rows_diff는 현재 행 수와 기대 행 수의 차이다. 빈 DB에 전체 복원했다면 0, 기존 DB에 덮어썼다면\n"
        "-- 백업 이후 생긴 행(복원은 행을 지우지 않는다)과 원래 있던 부모 밑에 들어간 자식 행만큼 남는다.\n"
        + "\nunion all\n".join(parts)
        + ";\n"
    )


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

    absent = known - set(tables)
    if manifest.get("version") is None:
        # 예전 백업: 네 테이블이 한꺼번에 없어야 한다. 일부만 없으면 불완전한 백업이다.
        if absent and absent != LEGACY_MISSING:
            raise SystemExit(f"불완전한 백업입니다(없는 테이블: {', '.join(sorted(absent))}).")
        if absent:
            print(f"  ! version 없는 예전 백업 — 없는 테이블은 복원하지 않음: {', '.join(sorted(absent))}")
    elif absent:
        raise SystemExit(f"필수 테이블이 백업에 없습니다: {', '.join(sorted(absent))} — 불완전한 백업입니다.")

    data = {}
    for table in tables:
        path = os.path.join(src, f"{table}.jsonl")
        if not os.path.exists(path):
            raise SystemExit(f"{table}: manifest에는 있는데 파일이 없습니다 — 불완전한 백업입니다.")
        rows = read_rows(path)
        if len(rows) != counts[table]:
            raise SystemExit(f"{table}: manifest {counts[table]}행인데 파일은 {len(rows)}행입니다.")
        data[table] = rows

    empty = sorted(t for t in MUST_HAVE_ROWS if not data.get(t))
    if empty:
        raise SystemExit(f"비어 있으면 안 되는 테이블이 0행입니다: {', '.join(empty)}")
    return data


def descendants(table: str) -> set:
    out = set()
    for child, (_, parent, _) in PARENTS.items():
        if parent == table:
            out |= {child} | descendants(child)
    return out


def parse_only(args: list):
    if not args:
        return None
    if len(args) != 2 or args[0] != "--only":
        raise SystemExit("usage: backup-to-sql.py <backup> <out> [--only 테이블,테이블]")
    only = {t.strip() for t in args[1].split(",") if t.strip()}
    unknown = sorted(only - {t for t, _ in RESTORE_TABLES})
    if unknown:
        raise SystemExit(f"알 수 없는 테이블: {', '.join(unknown)}")
    # 부모를 지우면 자식이 cascade로 같이 사라진다. 부모만 되돌리면 자식은 돌아오지 않으므로 묶음을 강제한다.
    missing = sorted(set().union(*(descendants(t) for t in only)) - only)
    if missing:
        raise SystemExit(f"--only에 cascade로 함께 사라지는 테이블이 빠졌습니다: {', '.join(missing)}")
    return only


def main() -> None:
    if len(sys.argv) < 3:
        raise SystemExit("usage: backup-to-sql.py <backup 디렉터리> <출력 디렉터리> [--only 테이블,테이블]")
    src, dst = sys.argv[1], sys.argv[2]
    only = parse_only(sys.argv[3:])

    # 이전 실행의 SQL이 섞이면 지금 백업에 없는 데이터가 들어간다. 빈 폴더만 받는다.
    if os.path.exists(dst) and (not os.path.isdir(dst) or os.listdir(dst)):
        raise SystemExit(f"출력 디렉터리가 비어 있지 않습니다: {dst} (새 폴더를 지정한다)")

    data = load_backup(src)
    if only is not None:
        not_in_backup = sorted(only - set(data))
        if not_in_backup:
            raise SystemExit(f"--only 테이블이 이 백업에 없습니다: {', '.join(not_in_backup)}")
    selected = [(t, pk) for t, pk in RESTORE_TABLES if t in data and (only is None or t in only)]

    names = [t for t, _ in selected]
    guarded = names + [t for t in RECONCILE_TABLES if t not in names]
    body = ["-- 트랜잭션 하나다. 실패하면 아무것도 바뀌지 않는다. psql: psql -v ON_ERROR_STOP=1 -f restore.sql", "begin;"]
    for table in guarded:
        body += triggers_off(table)

    row_diffs = []
    kept_ids = {}  # 백업 안에서 부모가 있는 행의 id(연쇄 고아 판정 · 기대 행 수 계산용)
    for table, pk in selected:
        rows = data[table]
        parent = PARENTS.get(table)
        expected = len(rows)
        if parent and parent[1] in kept_ids:
            kept = [r for r in rows if r.get(parent[0]) in kept_ids[parent[1]]]
            if len(kept) != len(rows):
                print(f"  ! {table}: 부모가 백업에 없는 행 {len(rows) - len(kept)}개 — 복원 시점 DB에도 부모가 없으면 건너뛴다")
            expected = len(kept)
            kept_ids[table] = {r.get("id") for r in kept}
        else:
            kept_ids[table] = {r.get("id") for r in rows}
        row_diffs.append((table, expected))
        if rows:
            body += upsert_sql(table, pk, rows)
        print(f"  {table:<32} {len(rows):>6} rows")

    body += ["-- 테이블 사이의 파생 상태", RECONCILE_SQL]
    for table in guarded:
        body += triggers_restore(table)
    body += [assert_sql(), "commit;", ""]

    os.makedirs(dst, exist_ok=True)
    with open(os.path.join(dst, "restore.sql"), "w", encoding="utf-8") as f:
        f.write("\n".join(body))
    with open(os.path.join(dst, "verify.sql"), "w", encoding="utf-8") as f:
        f.write(verify_sql(row_diffs))
    print(f"→ {dst}/restore.sql · verify.sql")


if __name__ == "__main__":
    main()
