#!/usr/bin/env python3
"""복호화한 백업(backup/*.jsonl)을 복원용 SQL 파일로 바꾼다.

PostgREST(service_role)로 되돌리지 않는 이유:
  - service_role은 테이블마다 필요한 권한만 갖고 있다(답변 UPDATE · 좋아요 INSERT 등이 없다).
    복원을 위해 상시 권한을 넓히지 않는다.
  - REST로 넣으면 트리거가 돈다. 좋아요 수가 다시 더해지고, 신고가 새 moderation 이벤트를 만든다.

그래서 이 SQL은 테이블 소유자(SQL Editor의 기본 역할 postgres, 또는 psql)로 실행한다.
소유자는 GRANT · RLS와 무관하게 쓸 수 있고, 트리거를 트랜잭션 안에서 잠깐 끌 수 있다.

  python3 -I .github/scripts/backup-to-sql.py <backup 디렉터리> <출력 디렉터리>

출력:
  NN_<table>.sql  테이블별 한 트랜잭션. 사용자 트리거를 끄고 → PK 기준 upsert → 다시 켠다.
  90_recount.sql  좋아요 · 신고 수를 실제 행 수로 다시 맞춘다(백업은 테이블마다 시점이 조금 다르다).
  99_verify.sql   행 수 · 집계 정합성을 확인한다(모든 mismatch가 0이어야 한다).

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

# 생성 컬럼은 INSERT에 넣을 수 없다. 서버가 같은 식으로 다시 계산한다.
# 테이블별로 적는다 — community_moderation_events.author_hash는 같은 이름의 **일반** 컬럼이라 빼면 안 된다.
GENERATED_COLUMNS = {
    "question_answers": {"author_hash"},
    "question_answer_replies": {"author_hash"},
}

# SQL Editor가 한 문장에 받는 크기를 넘지 않게 나눈다.
CHUNK = 500

RECOUNT_SQL = """\
-- 좋아요 · 신고 수를 실제 행 수로 맞춘다. hidden_at(숨김 상태)은 백업 값을 그대로 둔다.
begin;
alter table public.question_answers disable trigger user;
alter table public.question_answer_replies disable trigger user;

update public.question_answers a
   set like_count = (select count(*) from public.question_answer_likes l where l.answer_id = a.id),
       report_count = (select count(*) from public.question_answer_reports r where r.answer_id = a.id);

update public.question_answer_replies p
   set like_count = (select count(*) from public.question_answer_reply_likes l where l.reply_id = p.id),
       report_count = (select count(*) from public.question_answer_reply_reports r where r.reply_id = p.id);

alter table public.question_answers enable trigger user;
alter table public.question_answer_replies enable trigger user;
commit;
"""

VERIFY_SQL = """\
-- 집계 · 트리거 항목은 mismatch가 0이어야 한다.
-- rows_diff는 현재 행 수와 백업 행 수의 차이다. 전체 복원이면 0, 기존 DB에 덮어썼다면 백업 이후 생긴 행 수만큼 남는다.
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
select 'triggers_disabled', count(*)
  from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_namespace n on n.oid = c.relnamespace
 where n.nspname = 'public' and not t.tgisinternal and t.tgenabled = 'D'
{row_counts};
"""


def quote_ident(name: str) -> str:
    return '"' + name.replace('"', '""') + '"'


def read_rows(path: str) -> list:
    with open(path, encoding="utf-8") as f:
        return [json.loads(line) for line in f if line.strip()]


def table_sql(table: str, pk: list, rows: list) -> str:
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
        # 트리거(카운트 가산 · 신고 캡처 · 금칙어 검사)를 이 트랜잭션 동안만 끈다.
        # 실패하면 롤백되어 꺼진 채로 남지 않는다.
        f"alter table {target} disable trigger user;",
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
            f"select {cols} from jsonb_populate_recordset(null::{target}, ${tag}${payload}${tag}$::jsonb)\n"
            f"on conflict ({conflict}) {on_conflict};"
        )
    out += [f"alter table {target} enable trigger user;", "commit;", ""]
    return "\n".join(out)


def main() -> None:
    if len(sys.argv) != 3:
        raise SystemExit("usage: backup-to-sql.py <backup 디렉터리> <출력 디렉터리>")
    src, dst = sys.argv[1], sys.argv[2]

    with open(os.path.join(src, "manifest.json"), encoding="utf-8") as f:
        manifest = json.load(f)
    known = {t for t, _ in RESTORE_TABLES}
    unknown = [t for t in manifest["tables"] if t not in known]
    if unknown:
        raise SystemExit(f"RESTORE_TABLES에 없는 테이블이 백업에 있습니다: {', '.join(unknown)}")

    os.makedirs(dst, exist_ok=True)
    row_counts = []
    for n, (table, pk) in enumerate(RESTORE_TABLES, start=1):
        path = os.path.join(src, f"{table}.jsonl")
        if not os.path.exists(path):
            continue
        rows = read_rows(path)
        expected = manifest["counts"].get(table)
        if expected is not None and expected != len(rows):
            raise SystemExit(f"{table}: manifest {expected}행인데 파일은 {len(rows)}행입니다.")
        row_counts.append(
            f"union all\nselect 'rows_diff.{table}', "
            f"abs((select count(*) from public.{quote_ident(table)}) - {len(rows)})"
        )
        if not rows:
            continue
        name = f"{n:02d}_{table}.sql"
        with open(os.path.join(dst, name), "w", encoding="utf-8") as f:
            f.write(table_sql(table, pk, rows))
        print(f"  {name:<40} {len(rows):>6} rows")

    with open(os.path.join(dst, "90_recount.sql"), "w", encoding="utf-8") as f:
        f.write(RECOUNT_SQL)
    with open(os.path.join(dst, "99_verify.sql"), "w", encoding="utf-8") as f:
        f.write(VERIFY_SQL.format(row_counts="\n".join(row_counts)))
    print(f"→ {dst}")


if __name__ == "__main__":
    main()
