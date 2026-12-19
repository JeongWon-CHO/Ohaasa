# Supabase 스키마 · RLS · GRANT

## 스키마의 원본이 어디 있나 (중요)

`supabase/migrations/`를 순서대로 적용하면 운영 `public` 스키마가 재현된다. 2026-12-19 운영 카탈로그(`inspect-schema.sql`)와 대조했다 — 컬럼 · 제약 · 인덱스 · RLS · 정책 · 트리거와 활성화 상태 · 함수 본문 · 함수 ACL · 소유자(전부 `postgres`)가 일치하고, PUBLIC에 준 테이블 권한은 운영에도 없다.

| 테이블 | DDL 위치 |
| --- | --- |
| `horoscopes` · `user_devices` · `notification_log` · 커뮤니티 6개 테이블 · `sync_*` 트리거 · `update_updated_at` | `20260101000000_baseline_legacy_schema.sql` — 대시보드에서 손으로 만들었던 것을 운영 카탈로그에서 역으로 옮긴 기준선. 20260919 직전 상태다 |
| `user_devices` 알림 시간 · `notification_log` 슬롯 · claim RPC | `20260922000000_notification_scheduling.sql` |
| `community_bans` · `community_moderation_events` · 금칙어 · 신고 캡처 트리거 | `20261001000000_community_safety.sql` |
| `gogo_horoscopes` · `mezamashi_horoscopes` · `resolved_horoscopes` 뷰 | `20261026…` · `20261027…` |

- **기준선은 운영 DB에 실행하지 않는다**(이미 있다). 운영은 CLI 이력(`db push`)으로 마이그레이션을 적용하므로, 다음 `db push` 전에 **반드시** `supabase migration repair 20260101000000 --status applied` → `migration list`로 확인한다(`infra/aws/DEPLOYMENT.md`). 기준선이 원격의 마지막 마이그레이션보다 앞 번호라 보정하지 않으면 `db push`가 멈추고, `--include-all`로 밀면 운영에서 기준선이 실행된다. repair는 운영 객체가 온전할 때 이력만 맞추는 용도다.
- 장애 상황은 둘로 나눈다.
  - **행이 지워지거나 망가졌다**(테이블은 남음): 스키마는 그대로 두고 데이터만 되돌린다(→ backup.md 복원).
  - **테이블 · 프로젝트가 사라졌다**: 빈 프로젝트에 `supabase/migrations/`를 처음부터 순서대로 적용해 스키마를 다시 만든 뒤 데이터를 복원한다. 일부 테이블만 사라졌다면 기존 DB에 마이그레이션을 덧대지 말고 빈 DB에서 재구축하는 쪽이 안전하다. Edge Function · secret · 웹훅 · Max Rows 같은 프로젝트 설정은 마이그레이션에 없으니 따로 맞춘다.
- 기준선이 운영과 **의도적으로 다른 곳**: `TRUNCATE · REFERENCES · TRIGGER · MAINTAIN` 권한(대시보드 기본값, PostgREST로는 못 씀)과 `horoscopes`의 웹훅 트리거 `horoscope_notify`(운영에서도 DISABLED, → notifications.md)는 넣지 않았다.
- 운영과 어긋났는지 다시 볼 땐 `supabase/scripts/inspect-schema.sql`(읽기 전용 카탈로그 조회 — 구조 · RLS · 정책 · ACL(PUBLIC 포함) · 트리거 활성화 · 소유자 · 함수 본문)을 **올바른 프로젝트**의 SQL Editor에서 돌려 CSV로 받고, 같은 쿼리를 마이그레이션을 적용한 PGlite에 돌려 비교한다. 결과의 함수 본문·트리거 인자에 키가 박혀 있을 수 있으니 CSV는 레포 밖에 둔다.
- `supabase/tests/*.test.mjs`는 빈 PGlite에 **전체 마이그레이션**을 적용한 스키마로 돈다(Supabase 역할 · `extensions` 스키마만 흉내 낸다). 특정 마이그레이션 자체를 검증할 땐 그 직전까지만 적용한다(`setup(before)`). 실행: `backend/`에서 `npm run supabase:test`(backend에 설치된 PGlite를 쓴다).
- 운세 `horoscopes`의 PK는 `id`(uuid)이고 `(date, zodiac_sign)`은 UNIQUE 제약이다. upsert의 `onConflict`는 이 UNIQUE를 쓴다.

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

anon key로 upsert하려면 INSERT · UPDATE · SELECT 세 정책이 모두 필요하다. SELECT가 없으면 `"new row violates row-level security policy"`.

## PostgREST `db-max-rows`

- 이 프로젝트는 **1000**(2026-08-18 실측). 초과분은 **에러 없이 잘린다.** 플랜과 무관한 프로젝트 설정(Settings → API → Max Rows)이라 Pro 전환으로 풀리지 않는다.
- range 페이지네이션을 쓰면 페이지 크기를 `db-max-rows`보다 **작게**(이 프로젝트 관례 500) 두고, 정렬 키를 반드시 준다(합성 PK는 두 컬럼 모두). 정렬 없는 OFFSET은 중복·누락을 낸다 — **소규모 테이블에서는 재현되지 않으니 테스트 통과를 근거로 빼지 않는다.**
- Max Rows를 500 이하로 낮추면 "요청한 만큼 왔는가"로 다음 페이지를 판정하는 루프가 첫 페이지에서 끝난다.

## 마이그레이션 실행

CI가 대신 실행하지 않는다. `supabase db push` 또는 대시보드 SQL Editor에서 수동 실행. 운영 DB에 SQL을 실행하는 것은 명시 요청이 있을 때만.
