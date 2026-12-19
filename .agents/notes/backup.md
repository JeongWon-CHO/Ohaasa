# DB 백업 · 복원 (`.github/workflows/backup-db.yml`)

무료 티어는 자동 백업이 없다. 매일 KST 07:30(`30 22 * * *` UTC)에 테이블을 떠서 **암호화한 뒤** GitHub Actions 아티팩트로 30일 보관한다.

- **가장 아픈 손실은 원본 운세 테이블이다.** 방송사 API는 당일치만 주므로 `horoscopes`(+ `gogo_horoscopes` · `mezamashi_horoscopes`) 누적분은 날아가면 복구 수단이 없다. `user_devices`가 날아가면 전 사용자가 앱을 다시 열 때까지 알림이 끊긴다.
- **`pg_dump`가 아니라 PostgREST로 뜬다**(`.github/scripts/backup-tables.py`). DB 비밀번호 없이 `SUPABASE_SERVICE_ROLE_KEY` 하나로 끝나기 때문이다(pg_dump 경로는 pooler 접속 · 비밀번호 인코딩 · PG17 클라이언트 버전까지 맞아야 해서 실패 지점이 많았다).
  - **스키마 DDL은 담기지 않는다 — 데이터만이다.** 테이블이 통째로 사라지면 `supabase/migrations/`로 스키마를 먼저 되살린 뒤 데이터를 넣는다(→ supabase.md).
  - **반드시 `service_role` 키여야 한다.** anon은 `notification_log` · `*_reports`에 SELECT 권한이 없다.
- **`PAGE = 500`은 `db-max-rows`(1000)보다 작아야 한다.** 정렬 키 필수, 합성 PK는 두 컬럼 모두. `notification_log`는 정렬 키를 OpenAPI 스키마에서 동적으로 고른다.
- **조용한 실패 방지 장치 셋**: ① 응답이 배열이 아니면(에러 JSON) 즉시 중단 ② `horoscopes` · `user_devices`가 0행이면 실패 ③ `manifest.json`에 테이블별 행 수 기록.
- **암호화 필수.** 레포가 public이라 Actions 아티팩트는 GitHub에 로그인한 누구나 받을 수 있다. 백업엔 `device_id`(쓰기 권한의 베어러 토큰)·`push_token`·신고자 정보가 그대로 들어 있으므로 **age로 암호화한 `backup.tar.gz.age`만 올린다.** 2026-12-18 이전 아티팩트는 평문이었다.
  - 공개키: `.github/backup-recipient.txt`(post-quantum `age1pq1…`, age v1.3+ 필요). 워크플로는 age v1.4.0 릴리스 바이너리를 SHA256 고정으로 받는다.
  - 비밀키: 운영자 PC `~/ohaasa-backup.key` + 별도 보관 사본. **저장소·GitHub Secrets에 절대 두지 않는다.** 잃으면 모든 백업을 못 연다.
  - 키 교체: 새 키 쌍을 만들고 `backup-recipient.txt`만 바꾼다. 이전 백업은 이전 비밀키로만 열린다(30일 지나면 정리됨).
- **복원** (운영 DB 쓰기라 명시 요청 시에만. 2026-12-18 복호화·manifest까지 검증, 실제 POST 복원은 미검증)
  1. 복호화: 아티팩트 zip을 풀고 `age -d -i ~/ohaasa-backup.key -o backup.tar.gz backup.tar.gz.age && tar -xzf backup.tar.gz`. **평문은 레포 밖 임시 폴더에서 풀고, 끝나면 지운다.**
  2. 대조: `backup/manifest.json`의 행 수와 각 `.jsonl` 줄 수(`wc -l`)가 같은지 확인.
  3. JSONL → JSON 배열: PostgREST bulk insert는 배열을 받는다. `jq -s . backup/<table>.jsonl > <table>.json`. 행이 많으면 `jq -c` + `split -l 500`으로 나눠 여러 번 보낸다.
  4. 전송: `curl -X POST "$SUPABASE_URL/rest/v1/<table>" -H "apikey: $KEY" -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" -H "Prefer: resolution=merge-duplicates,return=minimal" --data-binary @<table>.json` (`$KEY`는 service_role).
     - `merge-duplicates`는 PK 기준 upsert다. 생성 컬럼(`author_hash` 등)은 INSERT에서 거절되므로 `jq 'map(del(.author_hash))'`로 빼고 보낸다.
     - 부모 → 자식 순서로(`question_answers` → `_likes` · `_replies` → `_reply_likes` …). 외래 키 때문에 반대면 실패한다.
  5. 특정 테이블만 되돌릴 땐 그 테이블 파일만 쓴다. 대안으로 JSONL을 `INSERT` 문으로 바꿔 SQL Editor에서 실행해도 된다.
- 신고 처리 SQL을 손으로 실행하는 구조라 `where` 절 사고가 이 백업이 막는 주된 시나리오다.

## 새 테이블을 만들면

`.github/scripts/backup-tables.py`의 `BASE_TABLES`에 `(테이블, 정렬키)`를 추가한다. 정렬키는 PK 전체(합성 PK면 모든 컬럼). **빠뜨려도 백업은 조용히 성공한다** — 2026-12-18까지 `gogo_horoscopes` · `mezamashi_horoscopes` · `community_bans` · `community_moderation_events`가 이렇게 빠져 있었다. `service_role`에 SELECT 권한이 있어야 한다(→ supabase.md).
