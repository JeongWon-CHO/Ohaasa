# DB 백업 · 복원 (`.github/workflows/backup-db.yml`)

무료 티어는 자동 백업이 없다. 매일 KST 07:30(`30 22 * * *` UTC)에 테이블을 떠서 GitHub Actions 아티팩트로 30일 보관한다.

- **가장 아픈 손실은 원본 운세 테이블이다.** 방송사 API는 당일치만 주므로 `horoscopes`(+ `gogo_horoscopes` · `mezamashi_horoscopes`) 누적분은 날아가면 복구 수단이 없다. `user_devices`가 날아가면 전 사용자가 앱을 다시 열 때까지 알림이 끊긴다.
- **`pg_dump`가 아니라 PostgREST로 뜬다**(`.github/scripts/backup-tables.py`). DB 비밀번호 없이 `SUPABASE_SERVICE_ROLE_KEY` 하나로 끝나기 때문이다(pg_dump 경로는 pooler 접속 · 비밀번호 인코딩 · PG17 클라이언트 버전까지 맞아야 해서 실패 지점이 많았다).
  - **스키마 DDL은 담기지 않는다 — 데이터만이다.** 그런데 일부 테이블은 DDL이 저장소에 없다(→ supabase.md).
  - **반드시 `service_role` 키여야 한다.** anon은 `notification_log` · `*_reports`에 SELECT 권한이 없다.
- **`PAGE = 500`은 `db-max-rows`(1000)보다 작아야 한다.** 정렬 키 필수, 합성 PK는 두 컬럼 모두. `notification_log`는 정렬 키를 OpenAPI 스키마에서 동적으로 고른다.
- **조용한 실패 방지 장치 셋**: ① 응답이 배열이 아니면(에러 JSON) 즉시 중단 ② `horoscopes` · `user_devices`가 0행이면 실패 ③ `manifest.json`에 테이블별 행 수 기록.
- **복원**: 아티팩트의 테이블별 `.jsonl`을 `service_role` 키로 PostgREST에 `POST`(`Prefer: resolution=merge-duplicates`)하거나 `INSERT` 문으로 바꿔 SQL Editor에서 실행. 특정 테이블만 되돌릴 땐 그 `.jsonl`만.
- 신고 처리 SQL을 손으로 실행하는 구조라 `where` 절 사고가 이 백업이 막는 주된 시나리오다.

## 새 테이블을 만들면

`.github/scripts/backup-tables.py`의 `BASE_TABLES`에 `(테이블, 정렬키)`를 추가한다. 정렬키는 PK 전체(합성 PK면 모든 컬럼). **빠뜨려도 백업은 조용히 성공한다** — 2026-12-18까지 `gogo_horoscopes` · `mezamashi_horoscopes` · `community_bans` · `community_moderation_events`가 이렇게 빠져 있었다. `service_role`에 SELECT 권한이 있어야 한다(→ supabase.md).
