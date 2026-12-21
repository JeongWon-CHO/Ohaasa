#!/usr/bin/env python3
"""PostgREST로 전 테이블을 떠서 테이블별 JSONL로 저장한다.

pg_dump 대신 REST를 쓰는 이유: DB 비밀번호가 필요 없다. 이미 크롤러가 쓰는
service_role 키 하나로 끝나고, 그 키는 RLS를 우회하므로 anon에게 SELECT가 닫힌
테이블(question_answer_reports 등)까지 전부 담긴다.

한계: 스키마 DDL은 담기지 않는다. 데이터만 있는 백업이다.
복원 절차는 .agents/notes/backup.md 참고.
새 테이블을 만들면 BASE_TABLES에도 추가한다 — 빠뜨려도 백업은 조용히 성공한다.
"""

import gzip
import json
import os
import sys
import urllib.error
import urllib.request

# db-max-rows(이 프로젝트는 1000)보다 작아야 "요청한 만큼 왔는가"로 다음 페이지
# 유무를 판정할 수 있다. 같거나 크면 서버 상한과 구분되지 않아 조용히 잘린다.
PAGE = 500

# (테이블, 정렬키). 정렬 없는 OFFSET은 페이지 간 행 순서를 보장하지 않아
# 중복·누락이 난다. 합성 PK인 테이블은 두 컬럼을 모두 준다.
WICH_TABLES = [
    ("horoscope_sources", "source"),
    # 원본 저장 후 생기는 고정·호환 기록을 먼저 떠서 원본이 빠질 가능성을 줄인다.
    ("daily_horoscope_sources", "date"),
    ("legacy_wich_dates", "date"),
    ("wich_horoscopes", "date,zodiac_sign"),
]

BASE_TABLES = [
    ("horoscopes", "id"),
    ("user_devices", "id"),
    ("question_answers", "id"),
    ("question_answer_likes", "answer_id,device_id"),
    ("question_answer_reports", "answer_id,device_id"),
    ("question_answer_replies", "id"),
    ("question_answer_reply_likes", "reply_id,device_id"),
    ("question_answer_reply_reports", "reply_id,device_id"),
    # 방송별 원본. horoscopes와 마찬가지로 방송사가 당일치만 주므로 날아가면 복구 수단이 없다.
    ("gogo_horoscopes", "date,zodiac_sign"),
    ("mezamashi_horoscopes", "date,zodiac_sign"),
    # 커뮤니티 운영. 신고 원문 스냅샷(원글이 삭제돼도 남는 유일한 기록)과 제재 목록.
    ("community_moderation_events", "id"),
    # 제재 목록은 반드시 마지막에 뜬다. 테이블을 차례로 뜨는 동안 생긴 차단 · 해제를 가장 늦게 반영해야
    # 복원 시 "차단 작성자 글은 숨김"을 이 목록 하나로 맞출 수 있다(→ backup-to-sql.py).
    ("community_bans", "device_id"),
]

# 비어 있으면 백업이 잘못된 것으로 보는 테이블. 나머지는 0행도 정상이다
# (아직 신고나 공감이 한 건도 없을 수 있다).
MUST_HAVE_ROWS = {"horoscopes", "user_devices"}


def fetch_page(base: str, key: str, table: str, order: str, offset: int) -> list:
    url = f"{base}/rest/v1/{table}?select=*&order={order}"
    req = urllib.request.Request(url)
    req.add_header("apikey", key)
    req.add_header("Authorization", f"Bearer {key}")
    req.add_header("Range-Unit", "items")
    req.add_header("Range", f"{offset}-{offset + PAGE - 1}")

    # Actions 로그는 공개 레포에서 누구나 본다. 응답 본문(message·details)에는 행 값이
    # 섞일 수 있으므로 로그엔 테이블명 · HTTP 상태 · PostgREST 오류 코드만 남긴다.
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            body = json.load(resp)
    except urllib.error.HTTPError as e:
        raise SystemExit(f"::error::{table} 조회 실패 (HTTP {e.code}, code={_error_code(e.read())})")
    except Exception as e:  # noqa: BLE001 - 네트워크/파싱 무엇이든 백업 실패로 다룬다
        raise SystemExit(f"::error::{table} 조회 실패 ({type(e).__name__})")

    # 에러 응답은 list가 아니라 {"message": ...} 형태로 온다. 이걸 빈 결과로
    # 흘려보내면 "0행짜리 정상 백업"으로 둔갑하므로 여기서 끊는다.
    if not isinstance(body, list):
        code = body.get("code") if isinstance(body, dict) else None
        raise SystemExit(f"::error::{table} 응답이 배열이 아닙니다 (type={type(body).__name__}, code={code})")
    return body


def _error_code(raw: bytes) -> str:
    """PostgREST 오류 응답에서 code(예: 42501)만 꺼낸다. 본문은 로그에 남기지 않는다."""
    try:
        data = json.loads(raw.decode("utf-8", "replace"))
    except Exception:  # noqa: BLE001
        return "unknown"
    code = data.get("code") if isinstance(data, dict) else None
    return str(code) if code else "unknown"


def fetch_schema(base: str, key: str) -> dict:
    """PostgREST OpenAPI에서 값이 아닌 컬럼 이름만 읽는다."""
    req = urllib.request.Request(f"{base}/rest/v1/")
    req.add_header("apikey", key)
    req.add_header("Authorization", f"Bearer {key}")

    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            document = json.load(resp)
    except Exception as e:  # noqa: BLE001 - 사전 스키마 확인 실패도 백업 실패다
        raise SystemExit(f"::error::PostgREST 스키마 조회 실패 ({type(e).__name__})")

    return document.get("definitions", {})


def dump_table(base: str, key: str, table: str, order: str, outdir: str) -> int:
    path = os.path.join(outdir, f"{table}.jsonl")
    total = 0
    offset = 0
    with open(path, "w", encoding="utf-8") as f:
        while True:
            rows = fetch_page(base, key, table, order, offset)
            for row in rows:
                f.write(json.dumps(row, ensure_ascii=False, sort_keys=True) + "\n")
            total += len(rows)
            if len(rows) < PAGE:
                break
            offset += PAGE
    return total


def main() -> None:
    base = os.environ.get("SUPABASE_URL", "").rstrip("/")
    key = os.environ.get("SUPABASE_SERVICE_ROLE_KEY", "")
    outdir = os.environ.get("OUTDIR", "backup")

    if not base or not key:
        raise SystemExit("::error::SUPABASE_URL 또는 SUPABASE_SERVICE_ROLE_KEY가 비어 있습니다.")

    os.makedirs(outdir, exist_ok=True)
    counts = {}

    schema = fetch_schema(base, key)
    notification_columns = set(schema.get("notification_log", {}).get("properties", {}))
    if not notification_columns:
        raise SystemExit("::error::notification_log 스키마가 없습니다.")
    required = {name for name, _ in WICH_TABLES}
    available = required.intersection(schema)
    if available and available != required:
        raise SystemExit(f"::error::WICH 스키마 일부 누락: {sorted(required - available)}")
    if not available:
        print("::warning::WICH 테이블 4개가 보이지 않아 v2 백업을 생성합니다.")
    notification_order = (
        "date,notification_type,scheduled_time"
        if {"notification_type", "scheduled_time"}.issubset(notification_columns)
        else "date"
    )
    tables = [
        *(WICH_TABLES if available else []),
        BASE_TABLES[0],
        BASE_TABLES[1],
        ("notification_log", notification_order),
        *BASE_TABLES[2:],
    ]

    for table, order in tables:
        n = dump_table(base, key, table, order, outdir)
        counts[table] = n
        print(f"  {table:<32} {n:>6} rows")

    required_rows = MUST_HAVE_ROWS | ({"horoscope_sources"} if available else set())
    empty = sorted(t for t in required_rows if counts.get(t, 0) == 0)
    if empty:
        raise SystemExit(f"::error::비어 있으면 안 되는 테이블이 0행입니다: {', '.join(empty)}")

    manifest = {"version": 3 if available else 2, "counts": counts, "page_size": PAGE, "tables": [t for t, _ in tables]}
    with open(os.path.join(outdir, "manifest.json"), "w", encoding="utf-8") as f:
        json.dump(manifest, f, ensure_ascii=False, indent=2)

    # 파일 하나로 묶어 아티팩트를 단순하게 유지한다.
    archive = f"{outdir}.tar.gz"
    import tarfile

    with tarfile.open(archive, "w:gz") as tar:
        tar.add(outdir, arcname=os.path.basename(outdir))

    print(f"\n총 {sum(counts.values())}행 · {os.path.getsize(archive)} bytes → {archive}")


if __name__ == "__main__":
    main()
