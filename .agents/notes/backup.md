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
- **복원**(운영 DB 쓰기라 명시 요청 시에만). 2026-12-18 복호화 · manifest까지 운영 백업으로 확인했고, SQL 변환 · 적용은 PGlite 왕복 테스트로만 검증했다(운영 DB 복원은 미실행).
  - **REST(service_role)로 되돌리지 않는다.**
    - service_role은 최소 권한이라 upsert가 막힌다(답변 · 답글 UPDATE, 좋아요 · 신고 INSERT, `notification_log` UPDATE 없음). 복원을 위해 상시 권한을 넓히지 않는다.
    - REST로 넣으면 트리거가 돈다. 좋아요 수가 백업값 위에 다시 더해지고, 신고 행마다 moderation 이벤트가 새로 생긴다.
  - 대신 **테이블 소유자(SQL Editor 기본 역할 `postgres` 또는 psql)로 SQL을 실행한다.** 소유자는 GRANT · RLS와 무관하고, 트리거를 트랜잭션 안에서만 끌 수 있다.
  1. 복호화: 아티팩트 zip을 풀고 `age -d -i ~/ohaasa-backup.key -o backup.tar.gz backup.tar.gz.age && tar -xzf backup.tar.gz`. **평문은 레포 밖 임시 폴더에서 풀고, 끝나면 지운다**(생성된 SQL도 평문이다).
  2. 변환: `python3 -I .github/scripts/backup-to-sql.py backup restore-sql`. **출력 폴더는 새 폴더여야 한다**(이전 SQL이 섞이면 지금 0행인 테이블에 옛 데이터가 들어간다). 다음이면 SQL을 만들지 않고 멈춘다.
     - manifest에 있는 파일이 없다 · 행 수가 다르다 · manifest에 없는 파일이 있다.
     - 필수 테이블이 manifest와 파일에서 통째로 빠졌다. 빠져도 되는 건 2026-12-18 이전 백업에 없던 `gogo_horoscopes` · `mezamashi_horoscopes` · `community_bans` · `community_moderation_events`뿐이다.
     - `horoscopes` · `user_devices`가 0행이다.
  3. 적용: `restore-sql/`의 파일을 **번호 순서대로** 실행한다(부모 → 자식, FK 때문).
     - `NN_<table>.sql`은 테이블마다 한 트랜잭션이다. 트리거별 활성 상태를 기록하고 끈 뒤 → PK 기준 upsert → **트리거마다 원래 상태로** 되돌린다. `enable trigger user`로 일괄 켜지 않는다 — 운영의 비활성 웹훅 `horoscope_notify`가 다시 켜진다. 실패하면 통째로 롤백되어 트리거가 꺼진 채로 남지 않는다(SQL Editor · psql에서 실패하면 `rollback`).
     - **복원은 행을 지우지 않는다.** 백업 이후 새로 생긴 행은 남는다.
     - 부모(답변 · 답글)가 복원 시점 DB에 없는 자식 행은 건너뛴다. 부모를 뜬 뒤 생긴 부모 · 자식 쌍이라 백업에 자식만 들어간 경우다. 건너뛰지 않으면 FK 오류로 그 테이블 전체가 롤백되고 앞 테이블만 커밋된 채로 남는다. 변환 단계에서 몇 행인지 출력한다.
     - **부분 복원은 FK 묶음 단위로 한다.** 답변을 지우면 cascade로 좋아요 · 신고 · 답글 · 답글 좋아요 · 답글 신고가 같이 사라지므로, 답변 파일만 넣으면 자식 행은 돌아오지 않는다. 묶음:
       - 답변: `question_answers` · `question_answer_likes` · `question_answer_reports` · `question_answer_replies` · `question_answer_reply_likes` · `question_answer_reply_reports`
       - 답글만 지워졌다면: `question_answer_replies` · `question_answer_reply_likes` · `question_answer_reply_reports`
       - 나머지 테이블은 독립이다. 어느 경우든 마지막에 `90_recount.sql` · `99_verify.sql`을 실행한다.
     - 기존 DB에 덮어쓸 때 UNIQUE가 PK와 따로 있는 테이블(`horoscopes (date, zodiac_sign)` · `user_devices.device_id` · 답변 `(question_date, device_id)` · 답글 `(answer_id, device_id)`)은, 백업 이후 같은 키로 **다른 id**의 행이 새로 생겼으면 충돌로 롤백된다. 그 행을 먼저 정리하고 다시 실행한다.
     - 파일이 커서 SQL Editor가 거부하면 psql로 실행한다.
  4. `90_recount.sql`: 테이블 사이의 파생 상태를 다시 맞춘다. 숨김 해제는 하지 않는다. 아래 "백업은 한 시점이 아니다" 참고.
  5. `99_verify.sql`: 모든 mismatch가 0이어야 한다. 단 `rows_diff`는 전체 복원이면 0(건너뛴 고아 행은 기대값에서 뺀다), 기존 DB에 덮어썼거나 처리 이력으로 차단을 되살렸으면 그만큼 남는다.
- **백업은 한 시점이 아니다.** `backup-tables.py`는 테이블을 순서대로 뜨므로 테이블 사이에 맞물린 상태가 어긋날 수 있다. 복원은 트리거를 끈 채 넣으니 이 상태를 `90_recount.sql`이 직접 맞추고 `99_verify.sql`이 확인한다. **테이블 사이에 맞물린 상태를 새로 만들면(트리거 · RPC) 두 파일에 같이 넣는다.** 지금 맞추는 것:

  | 맞물린 상태 | 어긋나는 경우 | 복원 후 처리 |
  | --- | --- | --- |
  | 좋아요 · 신고 수 = 실제 행 수 | 답변을 뜬 뒤 좋아요 · 신고가 들어옴 | 행 수로 다시 셈 |
  | 처리 이력 `removed` ⇒ 작성자가 차단 목록에 있음 | 차단 목록을 뜬 뒤 · 처리 이력 전에 차단 | 이력으로 차단을 되살림 |
  | 차단 작성자의 글은 숨김 | 답변을 뜬 뒤 차단 | 차단 목록 기준으로 숨김 |
  | 신고 수 ≥ 임계값(답변 4 · 답글 3) ⇒ 숨김 | 답변을 뜬 뒤 마지막 신고 | 임계값으로 숨김(임계값은 트리거 함수 본문의 `hide_threshold` 상수를 읽는다 — 그 줄 형식을 바꾸면 `hide_threshold.not_found`가 1이 된다) |
  | 자식 행에는 부모가 있음(FK) | 답변을 뜬 뒤 답변 · 좋아요가 같이 생김 | 부모 없는 자식만 건너뜀 |

  - 생성 컬럼은 테이블별로 뺀다(`backup-to-sql.py`의 `GENERATED_COLUMNS`). **`community_moderation_events.author_hash`는 같은 이름의 일반 컬럼이라 빼면 NOT NULL로 실패한다** — 이름만 보고 일괄 삭제하지 않는다.
  - 테스트: `supabase/tests/backup-restore.test.mjs` — 실제 `backup-tables.py`로 뜨고(PGlite를 읽는 가짜 PostgREST, 1212행으로 페이지 · 청크 분할 포함) 변환 · 적용까지 왕복한다. 빈 DB 전체 복원 · where 절 사고 뒤 덮어쓰기 · cascade 부분 복원 · 시점 불일치(백업 두 번을 섞어 재현: 집계 · 임계값 숨김 · 백업 도중 차단 두 경우 · 부모 없는 자식) · 불완전 백업 거절(필수 테이블 누락 포함) · 0행 테이블 · 실패 롤백 · 트리거 상태(DISABLED · REPLICA · ALWAYS) 유지 · 역할별 권한. PGlite가 없으면 임시 폴더에 설치하고 `PGLITE_MODULE` · `PGLITE_PGCRYPTO`로 경로를 넘긴다(파일 상단 주석).
- 신고 처리 SQL을 손으로 실행하는 구조라 `where` 절 사고가 이 백업이 막는 주된 시나리오다.

## 새 테이블을 만들면

`.github/scripts/backup-tables.py`의 `BASE_TABLES`에 `(테이블, 정렬키)`를, `backup-to-sql.py`의 `RESTORE_TABLES`에 `(테이블, PK)`를 FK 순서에 맞춰 추가한다. 생성 컬럼이 있으면 `GENERATED_COLUMNS`, FK가 있으면 `PARENTS`, 다른 테이블과 맞물린 파생 상태가 있으면 `90_recount.sql` · `99_verify.sql`(위 표)도 고친다. 예전 백업에 없을 테이블이면 `OPTIONAL_TABLES`에 넣는다. 테스트의 `TABLES`도 같이 맞춘다. 정렬키는 PK 전체(합성 PK면 모든 컬럼). **빠뜨려도 백업은 조용히 성공한다** — 2026-12-18까지 `gogo_horoscopes` · `mezamashi_horoscopes` · `community_bans` · `community_moderation_events`가 이렇게 빠져 있었다. `service_role`에 SELECT 권한이 있어야 한다(→ supabase.md).
