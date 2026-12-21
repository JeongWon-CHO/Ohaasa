# DB 백업 · 복원 (`.github/workflows/backup-db.yml`)

무료 티어는 자동 백업이 없다. 매일 KST 07:30(`30 22 * * *` UTC)에 테이블을 떠서 **암호화한 뒤** GitHub Actions 아티팩트로 30일 보관한다.

- **가장 아픈 손실은 원본 운세 테이블이다.** 방송사 API는 당일치만 주므로 `horoscopes`(+ `gogo_horoscopes` · `mezamashi_horoscopes` · `wich_horoscopes`) 누적분은 날아가면 복구 수단이 없다. `user_devices`가 날아가면 전 사용자가 앱을 다시 열 때까지 알림이 끊긴다.
- **`pg_dump`가 아니라 PostgREST로 뜬다**(`.github/scripts/backup-tables.py`). DB 비밀번호 없이 `SUPABASE_SERVICE_ROLE_KEY` 하나로 끝나기 때문이다(pg_dump 경로는 pooler 접속 · 비밀번호 인코딩 · PG17 클라이언트 버전까지 맞아야 해서 실패 지점이 많았다).
  - **스키마 DDL은 담기지 않는다 — 데이터만이다.** 테이블이 통째로 사라지면 `supabase/migrations/`로 스키마를 먼저 되살린 뒤 데이터를 넣는다(→ supabase.md).
  - **반드시 `service_role` 키여야 한다.** anon은 `notification_log` · `*_reports`에 SELECT 권한이 없다.
- **`PAGE = 500`은 `db-max-rows`(1000)보다 작아야 한다.** 정렬 키 필수, 합성 PK는 두 컬럼 모두. `notification_log`는 정렬 키를 OpenAPI 스키마에서 동적으로 고른다.
- **조용한 실패 방지 장치 셋**: ① 응답이 배열이 아니면(에러 JSON) 즉시 중단 ② `horoscopes` · `user_devices` · `horoscope_sources` 중 하나라도 0행이면 실패 ③ `manifest.json`에 테이블별 행 수 기록.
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
  2. 변환: `python3 -I .github/scripts/backup-to-sql.py backup restore-sql [--mode missing|overwrite] [--only 테이블,...]` → `restore.sql` · `verify.sql`. **출력 폴더는 새 폴더여야 한다.**
     - **모드**(새 DB에도 마이그레이션이 넣은 출처 설정이 있다)
       - `missing`(기본): 지금 DB에 없는 행만 넣는다. 남아 있는 행은 건드리지 않고, 다른 UNIQUE와 충돌하는 행도 건너뛴다. **지워진 행을 되살릴 때.**
       - `overwrite`: 남아 있는 행도 백업 값으로 되돌린다. **잘못된 UPDATE를 되돌릴 때만.** 백업 이후의 정상 변경(글 수정 등)도 함께 되돌아간다.
     - **두 모드 모두 되돌리면 안 되는 상태는 지킨다**(남아 있는 행 기준).
       - 숨김: `hidden_at`은 지금 DB와 백업 중 하나라도 숨김이면 숨김. 그래서 overwrite는 **백업 이후 운영자가 다시 공개한 글을 다시 숨긴다** — 그런 글이 있으면 답변 묶음을 빼고 복원하거나, 복원 뒤 다시 공개한다.
       - 처리 이력: 처리됨 → 대기로 돌아가지 않고, 남아 있는 행의 `notified_at`은 지워지지 않는다(신고 메일 재발송 방지). **지워졌다가 되살아난 대기 이력**은 백업 당시 `notified_at`이 비어 있었다면 메일이 다시 나간다(아직 검토할 신고라 의도된 동작).
       - 처리 후 90일이 지난 처리 이력은 넣지 않는다(`notify-community-moderation.mjs`의 보존 기간과 같다). 백업은 30일 보관이라 그 사이 보존 기간으로 지운 기록이 되살아날 수 있어서다.
       - 행을 바꾸지 않는 테이블(없는 행만 넣는다): `community_bans`, `notification_log`(되돌리면 끝난 배치가 '발송 중'으로 돌아가 같은 날 다시 보낸다), `user_devices`(수신 여부 · 알림 시간 · 푸시 토큰 · 발송 상태 — 되돌리면 수신 거부한 사용자에게 보내거나 중복 발송된다. 이 테이블의 잘못된 UPDATE는 백업 파일을 보고 손으로 고친다).
       - 숨김 해제 · 차단 해제가 필요하면 복원 뒤 운영자가 직접 한다.
     - **되살리기의 부작용**: 백업 이후 **의도적으로 지운 행도 되살아난다** — 사용자가 지운 글 · 운영자가 해제한(지운) 차단. 전체 복원보다 `--only`로 망가진 테이블만 고르고, 복원 뒤 그 기간의 삭제 · 해제 기록을 확인한다.
     - 다음이면 SQL을 만들지 않고 멈춘다.
     - manifest에 있는 파일이 없다 · 행 수가 다르다 · manifest에 없는 파일이 있다.
     - v3는 17개, v2는 기존 13개 테이블이 모두 필요하다. 버전 없는 백업은 기존 13개 또는 여기서 `gogo_horoscopes` · `mezamashi_horoscopes` · `community_bans` · `community_moderation_events`가 모두 빠진 9개만 허용한다.
     - `horoscopes` · `user_devices`가 0행이다.
     - 같은 PK가 두 번 담긴 행은 하나로 합치고(나중 것) 개수를 출력한다. `backup-tables.py`가 offset으로 페이지를 나눠 읽어, 덤프 도중 행이 들어오면 페이지 경계 행이 다음 페이지에 또 담길 수 있다(07:30 백업은 앱 사용 시간대다).
     - `--only`가 비었거나, 고른 테이블이 백업에서 모두 0행이다.
  3. 적용: `restore.sql` **하나**를 실행한다. 전체가 트랜잭션 하나다.
     - **알림 시간대(KST 06:00–10:00)와 크롤 시간대(05:30~)를 피해 실행한다.** 시작하자마자 대상 테이블을 모두 잠그고 커밋까지 쥐고 있어서, 그 사이 알림 발송 · 앱 기기 등록 · 크롤러가 막히고 Edge Function 타임아웃 · 재시도 · 실패 알람이 날 수 있다. 앱 쓰기와 잠금 순서가 엇갈려 데드락으로 롤백되면 다시 실행한다.
     - 순서: 트리거별 활성 상태(O · D · R · A) 기록 · 끄기 → 테이블별 insert(부모 → 자식) → 파생 상태 맞추기 → 트리거를 **각자 원래 상태로**(꺼 둔 웹훅 `horoscope_notify`는 꺼진 채로) → 정합성 검사 → commit.
     - **파생 상태 보정과 검사는 이번 복원이 실제로 넣거나 바꾼 행에만 한다**(INSERT … RETURNING으로 모은다). 운세만 복원하면 커뮤니티는 한 행도 바뀌지 않는다. 범위 밖의 상태(운영자가 신고가 남은 글을 다시 공개한 것 등)는 건드리지도, 실패로 보지도 않는다.
     - **정합성 검사가 하나라도 어긋나면 예외(`RESTORE_CHECK_FAILED`)로 전부 롤백한다.** 커밋 전에는 다른 세션에 아무것도 보이지 않으므로, 복원 도중 차단 글이 잠깐 공개되는 공백도 없다. 실패하면 아무것도 바뀌지 않은 상태다(SQL Editor · psql에서 `rollback`).
     - 데이터가 커서 SQL Editor가 거부하면 psql로 실행한다: `psql "<Connect → Session pooler 연결 문자열>" -v ON_ERROR_STOP=1 -f restore.sql`.
     - **복원은 행을 지우지 않는다.** 백업 이후 새로 생긴 행은 남는다.
     - 부모가 복원 시점 DB에 없는 자식 행은 건너뛴다(부모를 뜬 뒤 생긴 쌍). 부모가 대상 DB에 원래 있으면 그 밑에 넣는다.
     - **부분 복원**: `--only 테이블,테이블`. cascade로 함께 사라지는 자식 테이블을 빼면 거절한다(답변 → 좋아요 · 신고 · 답글 · 답글 좋아요 · 답글 신고, 답글 → 답글 좋아요 · 답글 신고).
     - `overwrite`에서 UNIQUE가 PK와 따로 있는 테이블(`horoscopes (date, zodiac_sign)` · `user_devices.device_id` · 답변 `(question_date, device_id)` · 답글 `(answer_id, device_id)` · 처리 이력 `(source, target_kind, target_id, reporter_device_id)`)은, 백업 이후 같은 키로 **다른 id**의 행이 새로 생겼으면 충돌로 전체가 롤백된다. 그 행을 먼저 정리하고 다시 실행한다(`missing`은 건너뛴다).
  4. **결과표**: `restore.sql`은 커밋 뒤 테이블별 `backup_rows · written · skipped`를 보여준다. `written`은 넣거나 바꾼 행이고, overwrite에서는 값이 같아도 대상 행 전부를 센다. 건너뛴 행은 이미 있는 행(missing · 유지 테이블) · 다른 UNIQUE와 충돌한 행 · 부모가 없는 행 · 보존 기간이 지난 처리 이력이다. 끝에 **주의** 항목으로, 이번 복원이 건드린 기존 글 중 신고 임계값 이상인데 공개 중인 글 수가 나온다 — 신고를 되살려 넘긴 글과 원래 넘긴 채 공개 중이던 글이 함께 잡힌다(운영자 판단 대상이라 숨기지 않았다).
  5. `verify.sql`: 같은 검사를 **DB 전체 기준**으로 보여주는 정보용 보고다. 빈 DB 전체 복원이면 전부 0이다. 기존 DB라면 복원 전부터 있던 상태나 운영자 판단(예: `answers.over_threshold_visible` — 신고가 남은 글을 다시 공개)이 잡힐 수 있다. `rows_diff`는 빈 DB 전체 복원이면 0(건너뛴 고아 행 · 보존 기간이 지난 처리 이력은 변환 시각 기준으로 기대값에서 뺀다).
- **백업은 한 시점이 아니다.** `backup-tables.py`는 테이블을 순서대로 뜨므로 테이블 사이에 맞물린 상태가 어긋날 수 있다. 복원은 트리거를 끈 채 넣으니 이 상태를 `restore.sql`이 직접 맞추고 검사한다(`backup-to-sql.py`의 `RECONCILE_SQL` · `CHECKS`). **테이블 사이에 맞물린 상태를 새로 만들면(트리거 · RPC) 두 곳에 같이 넣는다.** 지금 맞추는 것:

  | 맞물린 상태 | 어긋나는 경우 | 복원 시 처리 |
  | --- | --- | --- |
  | 좋아요 · 신고 수 = 실제 행 수 | 답변을 뜬 뒤 좋아요 · 신고가 들어옴 | 행 수로 다시 셈 |
  | 차단 작성자의 글은 숨김 | 답변을 뜬 뒤 차단 | `community_bans` 기준으로 숨김 |
  | 신고 수 ≥ 임계값(답변 4 · 답글 3) ⇒ 숨김 | 답변을 뜬 뒤 마지막 신고 | **새로 넣은 글만** 임계값으로 숨김 — 남아 있던 글의 공개 여부는 운영자 판단일 수 있다(임계값은 트리거 함수 본문의 `hide_threshold` 상수를 읽는다 — 그 줄 형식을 바꾸면 검사의 `hide_threshold.not_found`로 복원이 롤백된다) |
  | 자식 행에는 부모가 있음(FK) | 답변을 뜬 뒤 답변 · 좋아요가 같이 생김 | 부모 없는 자식만 건너뜀 |

  - **차단 여부의 근거는 `community_bans` 하나다.** 그래서 백업은 이 테이블을 **맨 마지막에** 뜬다 — 덤프 도중의 차단 · 해제가 가장 늦게 반영된다. 처리 이력(`removed`)으로 차단을 추론하지 않는다: 운영자가 `community_bans`에서 지워 해제한 차단이 되살아난다.
  - 복원은 숨김 해제 · 차단 해제 · 처리 상태 되돌리기를 절대 하지 않는다. 차단 추가도 백업에 있던 차단 행을 넣는 것 말고는 하지 않는다.
  - 생성 컬럼은 테이블별로 뺀다(`GENERATED_COLUMNS`). **`community_moderation_events.author_hash`는 같은 이름의 일반 컬럼이라 빼면 NOT NULL로 실패한다.**
  - 테스트: `supabase/tests/backup-restore.test.mjs` — 실제 `backup-tables.py`로 뜨고(PGlite를 읽는 가짜 PostgREST, 1212행으로 페이지 · 청크 분할 포함) 변환 · 적용까지 왕복한다. 덤프 도중 운영 작업은 가짜 서버의 훅(`onFirstRead`)으로, 테이블별 시점 차이는 백업 두 번을 섞어 재현한다. 실행: `backend/`에서 `npm run supabase:test`.
- 신고 처리 SQL을 손으로 실행하는 구조라 `where` 절 사고가 이 백업이 막는 주된 시나리오다.

## 새 테이블을 만들면

`.github/scripts/backup-tables.py`의 `BASE_TABLES`에 `(테이블, 정렬키)`를, `backup-to-sql.py`의 `RESTORE_TABLES`에 `(테이블, PK)`를 FK 순서에 맞춰 추가한다. 생성 컬럼이 있으면 `GENERATED_COLUMNS`, FK가 있으면 `PARENTS`, 다른 테이블과 맞물린 파생 상태가 있으면 `RECONCILE_SQL` · `CHECKS`(위 표)도 고친다. 백업 구성이 바뀌면 manifest `version`을 올리고 복원기의 판정도 맞춘다. 테스트의 `TABLES`도 같이 맞춘다. 정렬키는 PK 전체(합성 PK면 모든 컬럼). **빠뜨려도 백업은 조용히 성공한다** — 2026-12-18까지 `gogo_horoscopes` · `mezamashi_horoscopes` · `community_bans` · `community_moderation_events`가 이렇게 빠져 있었다. `service_role`에 SELECT 권한이 있어야 한다(→ supabase.md).


## WICH 배포와 복원

- **백업 도구를 main에 병합하기 전에** WICH 마이그레이션 두 개를 적용하고 PostgREST에서 service_role로 17개 테이블을 모두 읽을 수 있는지 확인한다. 병합 직후 백업 워크플로를 수동 실행해 v3와 17개 테이블을 확인한다. 새 백업은 한 테이블이라도 누락되면 실패한다. 스키마 캐시와 권한을 확인한다. 이전 9개·13개 백업은 복원만 지원한다.
- 전체 또는 부분 복원으로 추가·갱신한 고정 날짜마다 resolved_horoscopes_v2에서 같은 출처의 서로 다른 별자리 12건이 조회되어야 한다. RESTORE_CHECK_FAILED: pinned_horoscope가 나오면 전체 복원이 실패한다. 열린 트랜잭션은 ROLLBACK하고 해당 날짜 원본의 순위 충돌·번역 누락을 확인한다. 고정 이력만 복원하려면 대상 DB에 원본이 먼저 준비되어 있어야 한다.
- v3에는 출처 설정 `horoscope_sources`, 운세 `wich_horoscopes`, 고정 이력 `daily_horoscope_sources`, 구버전 등록일 `legacy_wich_dates`가 포함된다. 출처 설정은 0행이면 실패한다. 나머지 세 테이블은 비어 있어도 파일이 필요하다.
- 새 DB에서 기본 missing 복원은 마이그레이션의 기본 설정(WICH 비활성)을 보존한다. 백업 당시 설정까지 복구하려면 활성화 여부를 검토한 뒤 별도 출력 폴더에 `--only horoscope_sources --mode overwrite`로 변환하고 적용한다. 고정 이력과 등록일, 해당 날짜의 V1·V2 결과를 확인한다.
- WICH의 (date, rank)는 지연 UNIQUE다. missing은 이미 사용 중인 순위를 건너뛰고 별자리 PK로 충돌을 처리한다. overwrite는 순위 교환을 허용하며 트리거 복구 전에 제약을 검사한다. 최종 순위가 중복되면 전체 트랜잭션이 실패한다. 복원 중에는 출처 보호 트리거도 꺼지므로 고정일을 덮어쓸 때는 기존 발송 내용과 대조한다.
