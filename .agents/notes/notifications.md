# 푸시 알림

> 2026-12-18 코드 기준. 약어: EF = `supabase/functions/send-horoscope-notifications/index.ts`, MIG = `supabase/migrations/20260922000000_notification_scheduling.sql`.

## 발송 경로

```
AWS Scheduler (06:00–09:30 30분 간격 + 10:00 별도, KST) ─┐
Step Functions 크롤 성공 직후 ───────────────────────────┴→ notification-dispatcher Lambda
   → 06:00~now(상한 10:00)의 슬롯 전부를 순서대로 POST → EF → Expo Push API
```

- **발송 주체는 EF 하나다.** `backend/src/notifications/sender.ts` · `receipt-poller.ts`는 **아무도 import하지 않는 미사용 코드**다(커밋 `bd425ef`에서 연결이 끊겼다). 삭제 후보.
- 예전의 Database Webhook(`horoscope_notify`)은 비활성화 대상인데(`infra/aws/DEPLOYMENT.md`) 2026-12-19 확인 결과 **트리거는 비활성(DISABLED)이지만 객체는 남아 있다.** 다시 켜져도 Edge Function이 본문 `{}`를 400으로 거절하므로 알림은 나가지 않는다. 트리거 인자에 service_role 키가 박혀 있어 마이그레이션에는 옮기지 않았고, 키를 DB에 남겨 두지 않으려면 삭제하는 편이 낫다(운영 DB 작업이라 명시 요청 시에만, Database → Webhooks).
- dispatcher는 응답이 하나라도 non-2xx면 throw → Lambda 재시도 2회 → DLQ → 알람.
- 스케줄 기본값은 `DISABLED`(`infra/aws/template.yaml`).

## EF 처리 순서

1. **배치 dedup** — `notification_log` PK `(notification_type, date, scheduled_time)`.
   - `claim_notification_batch`(MIG): 처음이면 INSERT 후 true. 이미 있으면 `failed/partial/deferred`이거나 `running`이 15분을 넘긴 경우에만 다시 잡는다. 이미 `succeeded`면 200 `already_claimed`.
   - `finish_notification_batch`로 결과를 기록한다.
2. **준비 확인** — 실발송은 기기 claim 전에 pin_daily_horoscope RPC로 출처를 고정한다. dry-run은 뷰만 읽는다. 번역 12건 미준비는 409, 조회 오류는 500.
3. **기기 claim** — `claim_daily_horoscope_devices` RPC.
   - 조건: `notifications_enabled` · `push_token` not null · `notification_time = 슬롯` · `notification_state.daily_horoscope.last_sent_at`의 KST 날짜 ≠ 오늘.
   - keyset 페이지네이션(`device_id::text > after`, `order by device_id::text`, `limit ≤ 500`, `for update skip locked`). **조회와 동시에 `last_sent_at`을 기록한다** — 기기별 dedup이 여기서 일어난다.
   - `DEVICE_PAGE_SIZE = 500`(EF).
4. **메시지** — title `"{한글 별자리} 오늘의 운세"`, body는 `advice_ko` 첫 줄 150자, `data {zodiac_sign, date, source}`, priority high.
5. **발송** — 100개씩 chunk.
6. **티켓 처리**
   - 토큰 형식 오류 · `DeviceNotRegistered` → `notifications_enabled = false`.
   - 그 밖의 오류 · 예외 · 티켓 수 불일치 → `rollback_daily_horoscope_devices`로 `last_sent_at`을 되돌린다(`claimed_at`이 정확히 일치할 때만).
   - 실패가 하나라도 있으면 `partial` + 500. **receipt 폴링은 없다.**

## 함정

- 실발송은 RPC와 Edge Function 양쪽에서 source_pinned를 확인한다. 미고정 행은 기기 claim 전에 보류한다. 배치 종료 기록 실패는 준비 지연과 분리해 HTTP 500으로 전달한다.

- 10시 전에는 409 + deferred만 대기로 처리한다. 다음 실행이 다시 시도한다. 10시에도 미준비이면 오류로 처리하며 그 외 장애는 즉시 오류로 처리한다.
- 2026-12-19부터 뷰와 EF 모두 번역이 완전한 출처만 사용한다. 모든 방송사가 같은 제목을 사용한다. dry-run은 resolved_horoscopes_v2를 읽고 실발송은 같은 뷰를 반환하는 RPC를 쓴다. 기기가 없거나 Expo 전송이 실패해도 이미 고정한 출처를 유지한다.
- EF 인증은 `Authorization` 헤더 문자열 비교다. AWS 쪽 secret과 Edge secret `OHAASA_SERVICE_ROLE_KEY`가 다르면 401.
- 슬롯 입력 검증: EF는 06:00–09:30 · 10:00만 받는다. DB CHECK도 같은 9개 슬롯(MIG). 슬롯 목록을 바꾸면 EF · MIG · `packages/shared/src/constants/notificationTime.ts` · infra 스케줄을 같이 바꾼다.
- `dry_run`의 후보 수는 `last_sent_at` 필터 없이 세므로 실제보다 많다.
- 재배포: `supabase functions deploy send-horoscope-notifications --project-ref khszicvinkgtqsyqiecc` (명시 요청 시에만).

## 앱

- 알림 시간 선택: 9개 슬롯(`packages/shared/src/constants/notificationTime.ts`).
- `upsertDevice`(shared `lib/supabase.ts`)는 직렬화 큐로 돈다. 숨은 규칙:
  - 로컬에 별자리가 없으면 서버에 `notifications_enabled=false`를 강제한다.
  - 별자리는 파라미터보다 로컬 저장소 값을 우선한다.
  - `notificationTime`을 안 넘기면 로컬 값을 보낸다.
- `expo-notifications`는 정적 import 금지. guard는 StoreClient이면서 Android일 때만 걸린다(Expo Go Android는 SDK 53+에서 remote push가 없다 → `push_token = NULL · platform = NULL · notifications_enabled = false`가 정상).
- 알림 토글 `disabled` 조건: `permStatus.available === false`(Expo Go Android·시뮬레이터) 또는 별자리 없음(`settings.tsx`).
- **알림 탭 → 화면 이동은 iOS에만 있다**(`notifications.ts`, `app/index.tsx` 콜드 스타트, `usePushNavigation.ts`). payload의 `date`는 무시하고 최신 방송일로 맞춘 뒤 `dismissTo('/(tabs)')`. Android는 앱만 열린다.

### 권한 요청 플로우 (두 앱 동일)

- **최초 요청**(`usePushPermissionPrompt.ts`): `hasAskedPushPermission = false` · `pushToken = null` · 별자리 있음일 때 로딩 완료 1초 뒤 `PushPermissionSheet`. 토큰이 이미 있으면 asked만 true로 저장하고 시트는 안 띄운다.
  - "받을게요" → `requestPushToken()` → 토큰 저장 · `notificationsEnabled = true` · upsert
  - "나중에" → `hasAskedPushPermission = true`만 저장, 재표시 없음
- **설정 토글**: `useFocusEffect` + `AppState`로 진입·포그라운드 복귀 시 권한 재동기화.
  - `canAskAgain = true` → 네이티브 다이얼로그
  - `canAskAgain = false` → `NotificationDeniedSheet` → `Linking.openSettings()` → 복귀 시 `pendingActivationRef`로 자동 활성화
  - 시스템 권한 철회 시 토글을 `false`로 맞춘다 — **로컬만 바꾸고 서버는 건드리지 않는다.**
- FCM V1 자격증명: `eas credentials` → Android → FCM V1 Google Service Account Key. JSON은 커밋 금지.

## 확인 필요 (버그 의심, 미수정)

- **이미 지난 슬롯으로 알림 시간을 바꾸면 그날은 알림이 오지 않는다** — 그 슬롯 배치가 이미 `succeeded`라 `already_claimed`가 된다(SQL로 추론).
- **EF가 꺼둔 기기를 앱이 되살릴 수 있다** — `(tabs)/_layout.tsx`의 upsert가 로컬 `notificationsEnabled`를 그대로 올려, `DeviceNotRegistered`로 꺼진 행을 같은 토큰으로 다시 켠다(추정).
