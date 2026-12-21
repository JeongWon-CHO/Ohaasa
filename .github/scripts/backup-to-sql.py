#!/usr/bin/env python3
"""복호화한 백업(backup/*.jsonl)을 복원용 SQL로 바꾼다.

  python3 -I .github/scripts/backup-to-sql.py <backup> <출력 디렉터리> [--mode missing|overwrite] [--only 테이블,...]

모드(빈 DB에 전체 복원하면 둘의 결과는 같다):
  missing    (기본) 지금 DB에 없는 행만 넣는다. 남아 있는 행은 건드리지 않는다. 지워진 행을 되살릴 때.
  overwrite  남아 있는 행도 백업 값으로 되돌린다(잘못된 UPDATE를 되돌릴 때). 단 되돌리면 안 되는 상태는 지킨다 —
             hidden_at은 풀리지 않고, 처리 이력은 처리됨 → 대기로 돌아가지 않으며, 차단 · 알림 발송 기록 ·
             기기(수신 여부 · 알림 시간 · 토큰 · 발송 상태)는 남아 있는 행을 바꾸지 않는다.

출력(출력 디렉터리는 새 폴더여야 한다):
  restore.sql  **트랜잭션 하나.** 트리거 상태 기록 · 끄기 → 테이블별 insert → 이번 복원이 넣거나 바꾼 행에 한해
               파생 상태 맞추기 → 트리거를 원래 상태로 → 같은 범위의 정합성 검사(어긋나면 예외 → 전부 롤백) → commit.
               커밋 전에는 다른 세션에 아무것도 보이지 않으므로 복원 도중 노출 공백이 없다.
  restore.sql은 커밋 뒤 테이블별 결과표(백업 행 · 쓴 행 · 건너뛴 행)와 주의 항목을 보여준다.
  verify.sql   DB 전체 기준 정합성 보고(정보용). 운영자가 직접 내린 판단(신고가 남은 글을 다시 공개 등)도 잡힌다.

PostgREST(service_role)로 되돌리지 않는 이유:
  - service_role은 최소 권한이라 upsert가 막힌다(답변 UPDATE · 좋아요 INSERT 등이 없다).
  - REST로 넣으면 트리거가 돈다. 좋아요 수가 다시 더해지고, 신고가 새 moderation 이벤트를 만든다.
그래서 테이블 소유자(postgres)로 실행한다. 소유자는 GRANT · RLS와 무관하고 트리거를 잠깐 끌 수 있다.

백업은 한 시점의 스냅샷이 아니다(테이블을 차례로 뜬다). 테이블 사이에 맞물린 상태를 새로 만들면
RECONCILE_SQL과 CHECKS에 같이 넣는다(→ .agents/notes/backup.md).
"""

import argparse
import json
import os
import secrets

# 부모 → 자식 순서(FK). 값은 PK(= overwrite의 ON CONFLICT 대상). 새 테이블을 백업에 넣으면 여기에도 넣는다.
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
    ("horoscope_sources", ["source"]),
    ("wich_horoscopes", ["date", "zodiac_sign"]),
    ("daily_horoscope_sources", ["date"]),
    ("legacy_wich_dates", ["date"]),
    ("community_moderation_events", ["id"]),
    ("community_bans", ["device_id"]),
]

# manifest version이 없는 예전 백업(2026-12-18 이전)에는 이 네 테이블이 **한꺼번에** 없었다.
WICH_TABLES = {"horoscope_sources", "wich_horoscopes", "daily_horoscope_sources", "legacy_wich_dates"}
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

# overwrite에서 관리 상태가 약해지지 않게 하는 병합 규칙(t = 지금 DB 행, excluded = 백업 행).
#   숨김은 어느 쪽이든 숨겨져 있으면 숨김. 처리 이력은 진행 방향(대기 → 처리됨)으로만 움직인다.
MERGE = {
    "question_answers": {"hidden_at": "coalesce(t.hidden_at, excluded.hidden_at)"},
    "question_answer_replies": {"hidden_at": "coalesce(t.hidden_at, excluded.hidden_at)"},
    "community_moderation_events": {
        "status": "case when t.status <> 'pending' then t.status else excluded.status end",
        "resolved_at": "case when t.status <> 'pending' then t.resolved_at else excluded.resolved_at end",
        "resolution_note": "case when t.status <> 'pending' then t.resolution_note else excluded.resolution_note end",
        "notified_at": "coalesce(t.notified_at, excluded.notified_at)",
    },
}
# overwrite에서도 남아 있는 행을 바꾸지 않는 테이블(없는 행은 넣는다).
#   community_bans    차단 사유 · 시각은 지금 DB가 맞다.
#   notification_log  발송 배치 상태. 되돌리면 끝난 배치가 '발송 중'으로 돌아가 같은 날 다시 보낸다.
#   user_devices      수신 여부 · 알림 시간 · 푸시 토큰 · 발송 상태(notification_state)는 사용자의 최신 선택이거나
#                     서버의 발송 기록이다. 되돌리면 수신 거부한 사용자에게 보내거나 중복 발송 · 발송 중단이 난다.
#                     이 테이블의 잘못된 UPDATE는 백업 파일을 보고 손으로 고친다.
KEEP_EXISTING = {"community_bans", "notification_log", "user_devices"}

# 넣지 않는 행. 처리 이력은 처리 후 90일이 지나면 지운다(notify-community-moderation.mjs의 retentionCutoff와 같다).
# 백업은 30일 보관이라 그 사이 보존 기간이 지나 지운 기록이 되살아날 수 있다.
# 정리 작업의 삭제 조건(status <> 'pending' and resolved_at < cutoff)을 그대로 뒤집는다. resolved_at이 비어 있으면
# 정리 대상이 아니므로 넣는다(coalesce).
RETENTION_DAYS = 90
ROW_FILTER = {
    "community_moderation_events": f"coalesce(not (x.status <> 'pending' and x.resolved_at < now() - interval '{RETENTION_DAYS} days'), true)",
}


def expired_event(row: dict, now) -> bool:
    """ROW_FILTER와 같은 판정(변환 시각 기준). verify.sql의 기대 행 수 계산에만 쓴다."""
    from datetime import datetime, timedelta

    resolved = row.get("resolved_at")
    if row.get("status") == "pending" or not resolved:
        return False
    return datetime.fromisoformat(resolved.replace("Z", "+00:00")) < now - timedelta(days=RETENTION_DAYS)

# 이번 복원이 넣거나 바꾼 행을 모은다. 파생 상태 보정과 검사는 이 범위에서만 한다.
#   테이블 → (모을 임시 테이블, 반환할 컬럼, 새로 넣은 행인지 기록할지)
AFFECTS = {
    "daily_horoscope_sources": ("_affected_pins", "date", False),
    "question_answers": ("_affected_answers", "id", True),
    "question_answer_likes": ("_affected_answers", "answer_id", False),
    "question_answer_reports": ("_affected_answers", "answer_id", False),
    "question_answer_replies": ("_affected_replies", "id", True),
    "question_answer_reply_likes": ("_affected_replies", "reply_id", False),
    "question_answer_reply_reports": ("_affected_replies", "reply_id", False),
    "community_bans": ("_affected_bans", "device_id", True),
}
AFFECTED_TABLES = """\
-- 결과표는 커밋 뒤에도 이 세션에서 보이도록 on commit drop을 붙이지 않는다(세션이 끝나면 사라진다).
drop table if exists pg_temp._restore_summary;
create temp table _restore_summary (item text, backup_rows int, written int);
create temp table _affected_answers (id uuid, inserted boolean) on commit drop;
create temp table _affected_replies (id uuid, inserted boolean) on commit drop;
create temp table _affected_pins (id date primary key, inserted boolean) on commit drop;
create temp table _affected_bans (id text, inserted boolean) on commit drop;"""

# SQL 문장 하나에 넣는 행 수.
CHUNK = 500

# 자동 숨김 임계값은 트리거 함수 본문의 상수를 그대로 읽는다(값을 여기 복제하지 않는다).
THRESHOLD = """(select substring(prosrc from 'hide_threshold constant int := (\\d+)')::int
     from pg_proc where oid = 'public.{fn}()'::regprocedure)"""
ANSWER_THRESHOLD = THRESHOLD.format(fn="sync_answer_report_count")
REPLY_THRESHOLD = THRESHOLD.format(fn="sync_reply_report_count")

# 범위: 이번 복원이 건드린 답변 · 답글, 그리고 이번에 새로 들어간 차단의 작성자 글.
A_SCOPE = "(id in (select id from _affected_answers) or device_id::text in (select id from _affected_bans where inserted))"
R_SCOPE = "(id in (select id from _affected_replies) or device_id::text in (select id from _affected_bans where inserted))"
A_NEW = "id in (select id from _affected_answers where inserted)"
R_NEW = "id in (select id from _affected_replies where inserted)"

# 테이블 사이에 맞물린 파생 상태를 맞춘다. 숨김 해제 · 차단 추가 · 범위 밖 행 변경은 하지 않는다.
#   - 차단 여부의 근거는 community_bans 하나다. 백업은 이 테이블을 마지막에 뜨므로 덤프 도중의 차단 ·
#     해제가 가장 늦게 반영된다. 처리 이력(removed)으로 차단을 추론하지 않는다(해제한 차단이 살아난다).
#   - 신고 임계값 숨김은 이번에 **새로 넣은** 글에만 한다. 남아 있던 글의 공개 여부는 운영자 판단일 수 있다.
RECONCILE_SQL = f"""\
update public.question_answers a
   set like_count = (select count(*) from public.question_answer_likes l where l.answer_id = a.id),
       report_count = (select count(*) from public.question_answer_reports r where r.answer_id = a.id)
 where a.id in (select id from _affected_answers);
update public.question_answer_replies p
   set like_count = (select count(*) from public.question_answer_reply_likes l where l.reply_id = p.id),
       report_count = (select count(*) from public.question_answer_reply_reports r where r.reply_id = p.id)
 where p.id in (select id from _affected_replies);

-- 차단된 작성자의 글은 숨긴다(guard_community_content · resolve_community_event와 같은 규칙).
update public.question_answers set hidden_at = now()
 where hidden_at is null and device_id::text in (select device_id from public.community_bans) and {A_SCOPE};
update public.question_answer_replies set hidden_at = now()
 where hidden_at is null and device_id::text in (select device_id from public.community_bans) and {R_SCOPE};

-- 새로 넣은 글 중 신고 수가 임계값에 닿았는데 숨겨지지 않은 글을 숨긴다(트리거와 같은 규칙).
update public.question_answers set hidden_at = now()
 where hidden_at is null and report_count >= {ANSWER_THRESHOLD} and {A_NEW};
update public.question_answer_replies set hidden_at = now()
 where hidden_at is null and report_count >= {REPLY_THRESHOLD} and {R_NEW};
"""


def checks(scoped: bool) -> list:
    """(이름, 어긋난 행 수 SQL). scoped면 이번 복원 범위만, 아니면 DB 전체(verify.sql)."""
    a = f" and {A_SCOPE}" if scoped else ""
    r = f" and {R_SCOPE}" if scoped else ""
    a_new = f" and {A_NEW}" if scoped else ""
    r_new = f" and {R_NEW}" if scoped else ""
    return [
        ("answers.like_count", f"select count(*) from public.question_answers a where like_count <> (select count(*) from public.question_answer_likes l where l.answer_id = a.id){a}"),
        ("answers.report_count", f"select count(*) from public.question_answers a where report_count <> (select count(*) from public.question_answer_reports r where r.answer_id = a.id){a}"),
        ("replies.like_count", f"select count(*) from public.question_answer_replies p where like_count <> (select count(*) from public.question_answer_reply_likes l where l.reply_id = p.id){r}"),
        ("replies.report_count", f"select count(*) from public.question_answer_replies p where report_count <> (select count(*) from public.question_answer_reply_reports r where r.reply_id = p.id){r}"),
        ("answers.banned_author_visible", f"select count(*) from public.question_answers where hidden_at is null and device_id::text in (select device_id from public.community_bans){a}"),
        ("replies.banned_author_visible", f"select count(*) from public.question_answer_replies where hidden_at is null and device_id::text in (select device_id from public.community_bans){r}"),
        ("hide_threshold.not_found", f"select (case when {ANSWER_THRESHOLD} is null then 1 else 0 end) + (case when {REPLY_THRESHOLD} is null then 1 else 0 end)"),
        ("answers.over_threshold_visible", f"select count(*) from public.question_answers where hidden_at is null and report_count >= {ANSWER_THRESHOLD}{a_new}"),
        ("replies.over_threshold_visible", f"select count(*) from public.question_answer_replies where hidden_at is null and report_count >= {REPLY_THRESHOLD}{r_new}"),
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


def on_conflict_sql(table: str, pk: list, columns: list, mode: str) -> str:
    # missing: 어떤 UNIQUE와 충돌하든 그 행은 건너뛴다(지금 DB 행이 이긴다).
    # 지연 UNIQUE(date,rank)는 충돌 판정에 쓸 수 없어 PK만 지정한다.
    if mode == "missing" and table == "wich_horoscopes":
        return "on conflict (date, zodiac_sign) do nothing"
    if mode == "missing" or table in KEEP_EXISTING:
        return "on conflict do nothing"
    updates = [c for c in columns if c not in pk]
    if not updates:
        return "on conflict do nothing"
    merge = MERGE.get(table, {})
    sets = ", ".join(f"{quote_ident(c)} = {merge.get(c, f'excluded.{quote_ident(c)}')}" for c in updates)
    return f"on conflict ({', '.join(quote_ident(c) for c in pk)}) do update set {sets}"


def insert_sql(table: str, pk: list, rows: list, mode: str) -> list:
    generated = GENERATED_COLUMNS.get(table, set())
    columns = sorted({k for row in rows for k in row} - generated)
    missing = [c for c in pk if c not in columns]
    if missing:
        raise SystemExit(f"{table}: 백업에 PK 컬럼이 없습니다: {', '.join(missing)}")

    cols = ", ".join(quote_ident(c) for c in columns)
    target = f"public.{quote_ident(table)}"
    conflict = on_conflict_sql(table, pk, columns, mode)
    # 부모가 복원 시점 DB에 없는 자식 행은 넣지 않는다(부모를 뜬 뒤 생긴 쌍은 자식만 백업에 들어간다).
    # 같은 트랜잭션에서 먼저 넣은 부모와, 복원 대상 DB에 원래 있던 부모를 모두 본다.
    parent = PARENTS.get(table)
    conditions = []
    if table == "wich_horoscopes" and mode == "missing":
        conditions.append("not exists (select 1 from public.wich_horoscopes w where w.date=x.date and w.rank=x.rank)")
    if parent:
        conditions.append(f"exists (select 1 from public.{quote_ident(parent[1])} p where p.{quote_ident(parent[2])} = x.{quote_ident(parent[0])})")
    if table in ROW_FILTER:
        conditions.append(ROW_FILTER[table])
    row_filter = ("\n where " + " and ".join(conditions)) if conditions else ""
    affects = AFFECTS.get(table)

    out = [f"-- {table}: {len(rows)} rows ({mode})"]
    for i in range(0, len(rows), CHUNK):
        payload = json.dumps(
            [{k: v for k, v in r.items() if k not in generated} for r in rows[i : i + CHUNK]],
            ensure_ascii=False,
        )
        tag = "r" + secrets.token_hex(8)
        while f"${tag}$" in payload:
            tag = "r" + secrets.token_hex(8)
        statement = (
            f"insert into {target} as t ({cols})\n"
            f"select {cols} from jsonb_populate_recordset(null::{target}, ${tag}${payload}${tag}$::jsonb) x{row_filter}\n"
            f"{conflict}"
        )
        # 실제로 들어가거나 바뀐 행만 반환된다(건너뛴 행은 반환되지 않는다). 쓴 행 수는 결과표에 남긴다.
        if affects:
            sink, column, track_new = affects
            inserted = "(xmax = 0)" if track_new else "false"
            returning = f"returning {quote_ident(column)} as id, {inserted} as inserted"
            sink_cte = f", s as (insert into {sink} select id, inserted from w)\n"
        else:
            returning = "returning 1"
            sink_cte = ""
        n_rows = len(rows[i : i + CHUNK])
        out.append(
            f"with w as (\n{statement}\n{returning}\n)\n{sink_cte}"
            f"insert into _restore_summary select '{table}', {n_rows}, count(*) from w;"
        )
    return out


# 결과표의 주의 항목. 실패로 보지는 않는다(운영자가 판단할 일).
NOTICES = [
    # 남아 있던 글에 신고를 되살려 임계값을 넘겼지만, 공개 여부는 운영자 판단일 수 있어 숨기지 않았다.
    ("주의: 이번 복원이 건드린 기존 답변 중 신고 임계값 이상인데 공개 중",
     f"select count(*) from public.question_answers where hidden_at is null and report_count >= {ANSWER_THRESHOLD} and id in (select id from _affected_answers where not inserted)"),
    ("주의: 이번 복원이 건드린 기존 답글 중 신고 임계값 이상인데 공개 중",
     f"select count(*) from public.question_answer_replies where hidden_at is null and report_count >= {REPLY_THRESHOLD} and id in (select id from _affected_replies where not inserted)"),
]


def summary_sql() -> list:
    """커밋 직전에 주의 항목을 적고, 커밋 뒤 결과표를 보여준다."""
    notices = "\n".join(
        f"insert into _restore_summary select $n${name}$n$, null, ({query});" for name, query in NOTICES
    )
    return [notices]


SUMMARY_SELECT = """\
-- 결과: 테이블별 백업 행 · 쓴 행(넣거나 바꾼 행. overwrite는 값이 같아도 대상 행 전부를 센다) · 건너뛴 행. 건너뛴 행은 이미 있는 행(missing · 유지 테이블),
-- 다른 UNIQUE와 충돌한 행, 부모가 없는 행, 보존 기간이 지난 처리 이력이다.
select item, sum(backup_rows) as backup_rows, sum(written) as written,
       sum(backup_rows) - sum(written) as skipped
  from _restore_summary group by item
 order by min(case when backup_rows is null then 1 else 0 end), item;"""


def assert_sql() -> str:
    lines = ["do $chk$\ndeclare n bigint; bad text := '';\nbegin"]
    for name, query in checks(scoped=True):
        lines.append(f"  execute $q${query}$q$ into n;\n  if n <> 0 then bad := bad || ' {name}=' || n; end if;")
    lines.append("  if bad <> '' then raise exception 'RESTORE_CHECK_FAILED:%', bad; end if;\nend\n$chk$;")
    return "\n".join(lines)


def verify_sql(row_diffs: list) -> str:
    parts = [f"select '{name}' as check, ({query}) as mismatch" for name, query in checks(scoped=False)]
    parts += [
        f"select 'rows_diff.{table}', abs((select count(*) from public.{quote_ident(table)}) - {expected})"
        for table, expected in row_diffs
    ]
    return (
        "-- DB 전체 기준 보고(정보용). restore.sql은 자기가 건드린 범위를 이미 검사했다.\n"
        "-- 여기서 0이 아닌 항목은 복원 전부터 있던 상태이거나 운영자 판단(신고가 남은 글을 다시 공개 등)일 수 있다.\n"
        "-- rows_diff는 현재 행 수와 기대 행 수의 차이다. 빈 DB에 전체 복원했다면 0이다.\n"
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
    version = manifest.get("version")
    if version is None:
        if absent not in (WICH_TABLES, WICH_TABLES | LEGACY_MISSING):
            raise SystemExit(f"불완전한 백업입니다(없는 테이블: {', '.join(sorted(absent))}).")
    elif version == 2:
        if absent != WICH_TABLES:
            raise SystemExit("불완전한 백업입니다. v2는 기존 13개 테이블이 필요합니다.")
    elif version != 3:
        raise SystemExit("지원하지 않는 백업 버전입니다.")
    elif absent:
        raise SystemExit(f"필수 테이블이 백업에 없습니다: {', '.join(sorted(absent))} — 불완전한 백업입니다.")
    if absent:
        print(f"  ! 이전 백업에서 제외된 테이블: {', '.join(sorted(absent))}")

    data = {}
    for table in tables:
        path = os.path.join(src, f"{table}.jsonl")
        if not os.path.exists(path):
            raise SystemExit(f"{table}: manifest에는 있는데 파일이 없습니다 — 불완전한 백업입니다.")
        rows = read_rows(path)
        if len(rows) != counts[table]:
            raise SystemExit(f"{table}: manifest {counts[table]}행인데 파일은 {len(rows)}행입니다.")
        data[table] = rows

    required_rows = MUST_HAVE_ROWS | ({"horoscope_sources"} if version == 3 else set())
    empty = sorted(t for t in required_rows if not data.get(t))
    if empty:
        raise SystemExit(f"비어 있으면 안 되는 테이블이 0행입니다: {', '.join(empty)}")
    return data


def dedupe(table: str, pk: list, rows: list) -> list:
    """같은 PK가 두 번 담긴 행을 하나로 줄인다(나중 것을 남긴다).

    backup-tables.py는 offset으로 페이지를 나눠 읽으므로, 덤프 도중 앞쪽에 행이 들어오면 페이지 경계의 행이
    다음 페이지에 한 번 더 담길 수 있다. 그대로 두면 같은 INSERT 문에 같은 PK가 두 번 들어가 오류가 나거나
    (overwrite: ON CONFLICT가 같은 행을 두 번 갱신) 결과표 · 기대 행 수가 어긋난다.
    """
    seen = {}
    for row in rows:
        seen[tuple(json.dumps(row.get(c), sort_keys=True) for c in pk)] = row
    if len(seen) != len(rows):
        print(f"  ! {table}: 같은 PK가 중복된 행 {len(rows) - len(seen)}개 — 하나로 합친다(덤프 도중 페이지 경계 중복)")
    return list(seen.values())


def descendants(table: str) -> set:
    out = set()
    for child, (_, parent, _) in PARENTS.items():
        if parent == table:
            out |= {child} | descendants(child)
    return out


def parse_only(value):
    if value is None:
        return None
    only = {t.strip() for t in value.split(",") if t.strip()}
    if not only:
        raise SystemExit("--only가 비어 있습니다.")
    unknown = sorted(only - {t for t, _ in RESTORE_TABLES})
    if unknown:
        raise SystemExit(f"알 수 없는 테이블: {', '.join(unknown)}")
    # 부모를 지우면 자식이 cascade로 같이 사라진다. 부모만 되돌리면 자식은 돌아오지 않으므로 묶음을 강제한다.
    missing = sorted(set().union(*(descendants(t) for t in only)) - only)
    if missing:
        raise SystemExit(f"--only에 cascade로 함께 사라지는 테이블이 빠졌습니다: {', '.join(missing)}")
    return only


def main() -> None:
    parser = argparse.ArgumentParser(description="백업 JSONL → 복원 SQL")
    parser.add_argument("backup")
    parser.add_argument("out")
    parser.add_argument("--mode", choices=["missing", "overwrite"], default="missing")
    parser.add_argument("--only")
    args = parser.parse_args()
    only = parse_only(args.only)

    # 이전 실행의 SQL이 섞이면 지금 백업에 없는 데이터가 들어간다. 빈 폴더만 받는다.
    if os.path.exists(args.out) and (not os.path.isdir(args.out) or os.listdir(args.out)):
        raise SystemExit(f"출력 디렉터리가 비어 있지 않습니다: {args.out} (새 폴더를 지정한다)")

    data = load_backup(args.backup)
    if only is not None:
        not_in_backup = sorted(only - set(data))
        if not_in_backup:
            raise SystemExit(f"--only 테이블이 이 백업에 없습니다: {', '.join(not_in_backup)}")
    selected = [(t, pk) for t, pk in RESTORE_TABLES if t in data and (only is None or t in only)]
    if not any(data[t] for t, _ in selected):
        raise SystemExit("복원할 행이 없습니다(선택한 테이블이 모두 0행).")

    names = [t for t, _ in selected]
    guarded = names + [t for t in RECONCILE_TABLES if t not in names]
    body = [
        f"-- mode={args.mode}. 트랜잭션 하나다. 실패하면 아무것도 바뀌지 않는다.",
        "-- psql: psql -v ON_ERROR_STOP=1 -f restore.sql",
        "begin;",
        AFFECTED_TABLES,
    ]
    for table in guarded:
        body += triggers_off(table)

    row_diffs = []
    kept_ids = {}  # 백업 안에서 부모가 있는 행의 id(연쇄 고아 판정 · 기대 행 수 계산용)
    for table, pk in selected:
        rows = dedupe(table, pk, data[table])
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
        if table == "community_moderation_events":
            from datetime import datetime, timezone

            expired = sum(1 for r in rows if expired_event(r, datetime.now(timezone.utc)))
            if expired:
                print(f"  ! {table}: 보존 기간({RETENTION_DAYS}일)이 지난 처리 이력 {expired}개는 넣지 않는다")
            expected -= expired
        row_diffs.append((table, expected))
        if rows:
            body += insert_sql(table, pk, rows, args.mode)
        print(f"  {table:<32} {len(rows):>6} rows")

    body += ["-- 테이블 사이의 파생 상태(이번 복원이 건드린 범위만)", RECONCILE_SQL]
    if "wich_horoscopes" in names:
        # 지연된 순위 검사를 마쳐야 ALTER TABLE로 트리거 상태를 복구할 수 있다.
        body.append("set constraints all immediate;")
    if "daily_horoscope_sources" in names:
        # RETURNING으로 기록한 날짜만 실제 발송 뷰에서 검사한다.
        body.append("""
do $check_pins$
begin
  if exists (
    select p.id
    from _affected_pins p
    left join public.daily_horoscope_sources d on d.date = p.id
    left join public.resolved_horoscopes_v2 v
      on v.date = p.id and v.source = d.source and v.source_pinned
    group by p.id
    having count(v.zodiac_sign) <> 12 or count(distinct v.zodiac_sign) <> 12
  ) then
    raise exception 'RESTORE_CHECK_FAILED: pinned_horoscope';
  end if;
end;
$check_pins$;""")
    for table in guarded:
        body += triggers_restore(table)
    body += summary_sql()
    body += [assert_sql(), "commit;", SUMMARY_SELECT, ""]

    os.makedirs(args.out, exist_ok=True)
    with open(os.path.join(args.out, "restore.sql"), "w", encoding="utf-8") as f:
        f.write("\n".join(body))
    with open(os.path.join(args.out, "verify.sql"), "w", encoding="utf-8") as f:
        f.write(verify_sql(row_diffs))
    print(f"→ {args.out}/restore.sql · verify.sql (mode={args.mode})")


if __name__ == "__main__":
    main()
