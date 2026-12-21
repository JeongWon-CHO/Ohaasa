# Supabase 스키마 · RLS · GRANT

## 스키마의 원본이 어디 있나 (중요)

`supabase/`는 git 추적 대상이지만, **스키마 전체가 마이그레이션에 있지는 않다.**

| 테이블 | DDL 위치 |
| --- | --- |
| `horoscopes` · `user_devices` · `notification_log` | **없음** — 대시보드에서 수동 생성. 마이그레이션에는 ALTER만 있다(`20260922…notification_scheduling.sql`) |
| `question_answers` · `_likes` · `_reports` · `_replies` · `_reply_likes` · `_reply_reports` | **없음** — `supabase/`가 gitignore되던 시절 수동 실행됐고 git 이력에도 없다. 트리거(`sync_*`) · 임계값 · PEPPER도 운영 DB에만 있다 |
| `community_bans` · `community_moderation_events` · 금칙어 트리거 | `20261001000000_community_safety.sql` |
| `gogo_horoscopes` · `mezamashi_horoscopes` · `resolved_horoscopes` 뷰 | `20261026…` · `20261027…` |

- 위 "없음" 테이블에 대한 사실은 **운영 DB가 원본**이다. 코드나 이 문서로 단정하지 말고 SQL Editor로 확인한다.
- `supabase/tests/community-safety.test.mjs`의 스키마는 테스트용 근사치다(`author_hash`를 md5로 흉내 낸다). 운영 스키마의 근거로 쓰지 않는다.
- 이 DDL들을 마이그레이션으로 되살리는 것은 열린 작업이다 — 백업이 데이터만 담으므로 테이블이 통째로 사라지면 복원할 스키마가 없다(→ backup.md).

## GRANT 함정

- 이 프로젝트의 `public` 스키마 기본 권한은 `anon`에게 DML(SELECT/INSERT/UPDATE/DELETE)을 주지 않는다. `TRUNCATE · REFERENCES · TRIGGER`만 딸려온다.
- RLS 정책은 GRANT로 허용된 것 중 어떤 행인지를 거르는 층이다. **GRANT 없이 정책만 만들면 `permission denied`로 전부 막힌다.** (`question_answer_reports`가 이 함정에 걸려 신고가 한 건도 안 들어간 적이 있다.)
- **`service_role`도 GRANT가 필요하다.** 예전 마이그레이션이 `to anon`만 줘서 커뮤니티 6개 테이블은 service_role로도 막혔었다. 백업 워크플로가 처음 발견했다. 대시보드에서 만든 `horoscopes` 등은 기본 권한이 붙어 있어 대비 때문에 더 헷갈린다.
- `20261002000000_community_automation_insert.sql`이 service_role에 `question_answers` · `question_answer_replies` INSERT를 추가했다(AI 예시 답변용).
- **새 테이블은 역할별 최소 권한을 명시한다** — 일괄로 다 주지 않는다.
  - 앱이 직접 접근하는 테이블: 필요한 동작만 `anon`에 grant(예: 신고 테이블은 INSERT만 — SELECT를 열면 신고자 `device_id`가 노출된다).
  - 운영 전용 테이블: `revoke all … from public, anon, authenticated;` 후 `service_role`에만 grant(`community_bans` · `community_moderation_events`가 이 패턴, `20261001000000_community_safety.sql`).
  - 서버(Edge Function · 백업 · Actions)가 읽고 쓰는 테이블: `service_role` 권한을 따로 준다.
  - 실행 후 역할별 권한과 RLS 정책이 의도대로 붙었는지 함께 확인한다.

## user_devices RLS

anon key로 upsert하려면 INSERT · UPDATE · SELECT 세 정책이 모두 필요하다. SELECT가 없으면 `"new row violates row-level security policy"`. (DDL이 저장소에 없어 운영 상태는 대시보드에서 확인.)

## PostgREST `db-max-rows`

- 이 프로젝트는 **1000**(2026-08-18 실측). 초과분은 **에러 없이 잘린다.** 플랜과 무관한 프로젝트 설정(Settings → API → Max Rows)이라 Pro 전환으로 풀리지 않는다.
- range 페이지네이션을 쓰면 페이지 크기를 `db-max-rows`보다 **작게**(이 프로젝트 관례 500) 두고, 정렬 키를 반드시 준다(합성 PK는 두 컬럼 모두). 정렬 없는 OFFSET은 중복·누락을 낸다 — **소규모 테이블에서는 재현되지 않으니 테스트 통과를 근거로 빼지 않는다.**
- Max Rows를 500 이하로 낮추면 "요청한 만큼 왔는가"로 다음 페이지를 판정하는 루프가 첫 페이지에서 끝난다.

## 마이그레이션 실행

CI가 대신 실행하지 않는다. `supabase db push` 또는 대시보드 SQL Editor에서 수동 실행. 운영 DB에 SQL을 실행하는 것은 명시 요청이 있을 때만.

## WICH 대체 운세

- horoscope_sources.enabled의 WICH 초기값은 false다. 비활성화하면 기존 WICH 행도 공개 조회와 V2 선택에서 제외되므로 WICH로 출처를 고정한 날에는 후속 발송에 영향을 준다. 이미 내려받은 앱 캐시는 즉시 회수되지 않는다.

- 20261219000000_wich.sql은 날짜별 출처를 daily_horoscope_sources에 기록한다. service_role 전용 pin_daily_horoscope가 첫 실발송 배치의 선택을 고정한다.
- 운영 순서는 DB(V2 뷰와 별도 호환 마이그레이션) → 양 앱 새 출처 지원 → Edge Function → AWS 수집기·발송기다. 구버전 앱은 낯선 출처에 undefined를 표시하고 영속 캐시 저장을 건너뛰므로 호환성과 번역·배포 허락을 확인한 뒤 수집을 활성화한다. 발송 도중에는 전환하지 않는다.

- horoscope_sources에서 표시 이름·표시 방식·점수·행운 항목·목록 순서를 관리한다. resolved_horoscopes_v2와 broadcast_horoscopes_v2는 source_config를 포함한다. 신규 방송사는 수집 및 SQL 후보·우선순위도 추가해야 한다.
- 20261221000000_legacy_wich.sql은 기존 뷰를 resolved_horoscopes_v1_base로 보존한다. 등록일만 V2 결과를 기존 컬럼으로 투영하고 WICH를 gogo로 변환한다. 나머지는 기존 정책 그대로다. 종료 시 별도 마이그레이션에서 activate_legacy_wich 함수와 래퍼 뷰 제거 후 원래 이름을 복구하고 legacy_wich_dates를 제거한다.
- protect_pinned_horoscope 트리거는 고정된 날짜·출처의 기존 행에 대한 UPDATE, upsert의 UPDATE, DELETE를 건너뛴다. 다른 출처와 미고정 날짜는 계속 수집한다. 고정 이후 수동 변경도 같은 제한을 받는다. 출처 고정과 변경, 호환 등록은 날짜별 트랜잭션 잠금을 공유한다.
- service_role 전용 activate_legacy_wich는 KST 오늘·내일만 허용한다. 오늘은 V1과 V2의 12개 별자리·순위·번역·안내 문구를 확인한다. 내일은 원본 12건과 양쪽 뷰 비공개를 확인한다.
