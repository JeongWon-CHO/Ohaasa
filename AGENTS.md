# AGENTS.md — ohaasa 작업 지침

> **이 파일이 에이전트 지침의 원본이다.** Codex는 이 파일을 직접 읽고, Claude Code는 `CLAUDE.md`의 `@AGENTS.md`로 읽는다.
> 공통 규칙은 이 파일과 `.agents/notes/`에만 쓴다. `CLAUDE.md`에 쓰면 Codex가 못 본다.
> 이 파일은 짧게 유지한다(Codex는 기본 32KiB까지만 읽는다). 기능별 상세는 아래 "상세 노트"로 보낸다.

## 프로젝트 개요

일본 아침 방송 3곳(아사히 おはよう朝日です · 고고별자리 · 메자마시)과 대체 소스 WICH의 별자리 운세를 수집·번역해 Supabase에 저장하고, React Native Expo 앱(Android · iOS)에 표시하며, 사용자가 고른 시각에 푸시 알림을 보낸다. 공개 UGC인 커뮤니티(오늘의 질문 · 답글 · 신고 · 차단)가 있다.

**로그인 없음.** 사용자는 `device_id`(AsyncStorage 영속 UUID, 재설치 시 재생성)로만 식별한다.

## 아키텍처

```
AWS (infra/aws, SAM — 배포 절차는 infra/aws/DEPLOYMENT.md)
  ├─ Scheduler 05:30 KST → Step Functions (state-machine.asl.json)
  │    ├─ crawl-handler Lambda: 주 방송과 WICH 병렬 수집 → 번역 → 저장
  │    │    stale·partial이면 20분 대기 후 재시도, 최대 3회 → 실패 시 NoFreshData
  │    └─ 성공 시 notification-dispatcher Lambda 호출
  ├─ Scheduler 06:00–10:00 KST, 30분 간격 → notification-dispatcher Lambda
  │    └─ 06:00~현재까지의 슬롯을 전부 순서대로 → Edge Function send-horoscope-notifications
  │         └─ notification_log claim → resolved_horoscopes_v2 준비 확인 → 기기 claim RPC → Expo Push
  └─ broadcast collector (06:05–07:45 KST, 20분 간격) → gogo_horoscopes · mezamashi_horoscopes

Supabase
  ├─ horoscopes (UNIQUE date+zodiac_sign) · gogo_horoscopes · mezamashi_horoscopes
  ├─ resolved_horoscopes 구버전 호환 뷰 · resolved_horoscopes_v2 뷰 — 날짜마다 "완전한" 소스 하나만 노출
  └─ user_devices · notification_log · 커뮤니티 테이블

GitHub Actions — 크롤링은 수동 비상용(crawl-and-notify.yml)만 남았다.
  백업 · 커뮤니티 신고 메일 알림 · AI 예시 답변 생성 · 방송 갱신 시각 모니터링

앱 — 운세는 resolved_horoscopes_v2, 통계 추이는 horoscopes(source='ohaasa')를 읽는다
```

## 코드 배치

- `packages/shared/src/` (`@ohaasa/shared`) — 두 앱 공통: `context`(Zodiac · HoroscopeDate) · `lib`(Supabase 호출 · AsyncStorage 모듈 · 캐시 · 금칙어 필터) · `hooks` · `constants` · `types`. **플랫폼 무관 로직은 기본적으로 여기에 둔다.**
- `apps/<플랫폼>/app/` — expo-router 화면. 탭 구성이 플랫폼마다 다르다(Android 5탭: 오늘·순위·통계·커뮤니티·설정 / iOS 5탭: 오늘·일기·통계·커뮤니티·My).
- `apps/<플랫폼>/src/` — 플랫폼별 UI 컴포넌트·훅, 알림(`lib/notifications.ts`). iOS 전용: journal · sketch · 커뮤니티 약관 · 차단 큐.
- `backend/src/` — `crawler`(아사히) · `gogo` · `mezamashi` · `wich` · `translator` · `db` · `lambda`(핸들러) · `main.ts`(CLI). `notifications/`는 **미사용 코드**다(→ notes/notifications.md).
- `infra/aws/` — SAM 템플릿 · 상태 머신 · 운영 스크립트.
- `supabase/` — `functions` · `migrations` · `tests`. git 추적 대상이다.
- `docs/` — **GitHub Pages(`main:/docs`)로 서비스된다.** 앱이 링크하는 공개 페이지(개인정보처리방침 · 커뮤니티 가이드라인)만 둔다. 운영·배포 기록은 `.agents/notes/ops/`에 둔다.
  - 레포 자체가 public이라 어느 폴더든 누구나 볼 수 있다. AWS 계정 ID · 리소스 ARN · 이메일 같은 값은 문서에 적지 않거나 마스킹한다.

규칙:

- **화면은 orchestration만 한다** — 훅 호출 · state · 컴포넌트 조합. UI 섹션은 `components/<화면명>/`으로, 데이터 로딩·가공은 훅으로 내린다. `stats.tsx`가 기준점.
- **로컬 데이터는 shared `lib/`의 AsyncStorage 모듈을 거친다.** 화면에서 AsyncStorage를 직접 읽지 않는다. `ohaasa:` 키는 두 앱이 공유하므로 키를 바꾸면 양쪽 마이그레이션이 필요하다.
- 서버 호출은 shared `lib/supabase.ts`를 거친다. (현재 예외: 플랫폼별 `useHoroscopeTrends` · `useAvailableHoroscopeMonths`가 직접 쿼리한다.)
- **Android·iOS에 중복 구현된 곳**(`useHoroscopeTrends`, 커뮤니티 컴포넌트, 설정 화면 등)은 한쪽만 고치기 쉽다. 변경 시 다른 플랫폼도 확인한다.

## 보안 불변식

- `service_role` 키는 앱에 절대 넣지 않는다. 앱은 `EXPO_PUBLIC_` anon key만 쓴다.
- **공개 피드 조회는 `device_id` 컬럼을 절대 select하지 않는다.** 쓰기 RLS가 `device_id`를 베어러 토큰처럼 신뢰(`USING(true)`)하므로, 노출되면 남의 글을 수정·삭제할 수 있다.
- 신고·검토 테이블은 anon에게 SELECT를 열지 않는다(신고자 `device_id` 노출).
- **새 테이블은 역할별 최소 권한을 마이그레이션에 명시한다.** 앱이 직접 접근하는 테이블에만 필요한 동작의 `anon` 권한을 주고, 운영 전용 테이블은 `anon`·`authenticated`를 `revoke`한다(`20261001000000_community_safety.sql` 참고). 서버가 읽고 쓰는 테이블은 `service_role` 권한도 따로 준다. GRANT를 빠뜨리면 RLS 정책이 있어도 `permission denied`로 조용히 막히므로, 실행 후 권한과 RLS를 함께 검증한다(→ notes/supabase.md).
- `author_hash`의 PEPPER는 바꾸지 않는다. 바꾸면 모든 사용자의 차단 목록이 무효가 된다.
- 비밀값(환경변수 값, 토큰, 서비스 계정 JSON)을 로그·문서·커밋에 남기지 않는다. `google-services.json`은 커밋 대상, Firebase service account JSON은 커밋 금지.

## 앱 공통 원칙

- `expo-notifications` · `expo-media-library`는 정적 import 금지 — 필요한 환경에서만 `await import()`.
- `requestPushToken()`은 절대 throw하지 않는다. 실패는 `{ token: null, platform: null }`.
- 네트워크·기기 등록 실패가 운세 화면을 막지 않는다. `console.warn`만 남긴다.
- 별자리 전역 상태는 `ZodiacContext`(shared). 화면에서 AsyncStorage 직접 읽기 금지.

## 환경변수

| 변수 | 위치 | 용도 |
| --- | --- | --- |
| `SUPABASE_URL` · `SUPABASE_SERVICE_ROLE_KEY` | backend · Lambda · Actions | service_role — 앱 노출 금지 |
| `OPENAI_API_KEY` · `OPENAI_MODEL` | backend · Lambda · Actions | 번역 · AI 예시 답변 |
| `OHAASA_SERVICE_ROLE_KEY` | Edge Function secret | dispatcher가 보내는 키와 **같아야 한다**(다르면 401) |
| `RESEND_API_KEY` · `MODERATION_EMAIL_FROM/TO` | Actions | 신고 메일 알림 |
| `REVIEW_ANSWER_DEVICE_ID` · `REVIEW_REPLY_DEVICE_ID` | Actions | AI 예시 답변 작성자 |
| `EXPO_PUBLIC_SUPABASE_URL` · `EXPO_PUBLIC_SUPABASE_ANON_KEY` | 앱 | anon 접속 |

## 작업 규칙

- 한 번에 하나의 단계만 구현한다. 요청 범위 밖의 리팩터링이나 파일 정리는 하지 않는다.
- 기존 사용자 변경사항을 되돌리거나 덮어쓰지 않는다.
- 스키마·API 구조 변경은 테스트로 먼저 감지한다. 관련 테스트와 호출부를 함께 점검한다.
  - backend: `npm test` · 커뮤니티 자동화: `npm run community:test` · 마이그레이션 · 백업 복원(PGlite): `npm run supabase:test` (모두 `backend/`)
- 변경 후 영향 범위에 맞는 타입 검사 · 테스트 · 빌드를 실행한다.
- **외부 상태를 바꾸는 작업은 명시적으로 요청받았을 때만 한다** — EAS 빌드·제출, Play Console, `sam deploy`, `supabase functions deploy`, 운영 DB SQL.
- 코드가 이 문서와 다르면 코드가 맞다. 발견하면 문서를 고친다. 동작·구조를 바꾸는 작업은 같은 PR에서 관련 노트도 갱신한다.

## Git

- 기본 브랜치는 `main`. 작업은 항상 새 브랜치에서 하고 PR로 합친다.
- **브랜치 이름: `<type>/#<이슈번호>/<kebab-case-설명>`** — 예: `feat/#74/daily-broadcast-collection`, `fix/#86/p0-horoscope-cache-retry-feed`.
  - 이슈가 없으면 번호를 뺀다: `chore/android-2.0.0`.
  - `type`: `feat` · `fix` · `refactor` · `chore` · `test` · `docs`
- **커밋 메시지: `<type>: <한국어 설명>`** — 예: `fix: 커뮤니티 AI 예시 중복 처리 및 예약 시간 변경`. PR 번호 `(#NN)`은 squash 머지 때 붙는다.
- PR 본문은 `.github/pull_request_template.md`를 따른다.

## 상세 노트 — 해당 작업 전에 먼저 읽는다

| 작업 대상 | 노트 |
| --- | --- |
| 크롤러 · 번역 · `backend/src` · `infra/aws` · 운세 테이블/뷰 | `.agents/notes/crawler.md` |
| 푸시 알림 · Edge Function · 알림 권한·시간 UI | `.agents/notes/notifications.md` |
| 커뮤니티(오늘의 질문 · 답글 · 신고 · 차단 · 모더레이션) | `.agents/notes/community.md` |
| 통계 · 운세 리뷰 · 기록 탭 · 운세 캐시/egress | `.agents/notes/stats.md` |
| Supabase 스키마 · RLS · GRANT · 마이그레이션 | `.agents/notes/supabase.md` |
| DB 백업 · 복원 | `.agents/notes/backup.md` |
| 배포 · 버전 · 권한/privacy manifest · 이미지 공유 | `.agents/notes/release.md` |
| 운영 절차 · 배포 기록(커뮤니티 운영, 방송 수집 스택, 메자마시, Node 보안 패치, 앱 심사 메모) | `.agents/notes/ops/` |

## 고정 정보

- 개인정보처리방침: `https://jeongwon-cho.github.io/Ohaasa/privacy-policy.html`
- 커뮤니티 가이드라인: `https://jeongwon-cho.github.io/Ohaasa/community-guidelines.html`
- 버전의 진실은 각 앱 `app.config.js`의 `version` 하나다(설정 화면 푸터도 여기서 읽는다).
