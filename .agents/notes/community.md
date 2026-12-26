# 커뮤니티 (오늘의 질문 · 답글 · 신고 · 차단 · 모더레이션)

이 앱의 첫 공개 UGC. "내 생각을 먼저 남기게" 하는 게 핵심이라 작성 전에는 피드를 보여주지 않는다.

> 운영 절차는 `.agents/notes/ops/community-safety-operations.md`. 스키마 근거는 `supabase/migrations/20260101000000_baseline_legacy_schema.sql`(6개 테이블 · `sync_*` 트리거 · 임계값 · PEPPER)과 `20261001000000_community_safety.sql`이다(→ supabase.md).

## 코드 위치

- shared(`@ohaasa/shared`): `lib/supabase.ts`(서버 호출) · `moderation.ts` · `replySeen.ts` · `questionAnswers.ts` · `contentFilter.ts` · `hooks/useAnswerFeed.ts` · `constants/links.ts`
- 앱별(android·ios 각각): `src/hooks/useAnswerReplies.ts` · `useNewReplyBadge.ts` · `useQuestionAnswerForm.ts` · `src/components/daily-question/*`(중심은 `DailyQuestionView.tsx`)
- iOS 전용: `src/lib/communityBlockQueue.ts` · `communityTerms.ts` · `app/terms.tsx`
- 진입: 두 앱 모두 `app/(tabs)/community.tsx`. Android `daily-question.tsx`는 date/mode 파라미터로 들어올 때만 쓰고, 없으면 탭으로 Redirect.
- 테스트: `apps/ios/src/lib/__tests__/community-*.test.cjs` · `.github/scripts/community-automation.test.mjs`(`npm run community:test`) · `supabase/tests/`(PGlite)

## 서버 규칙

- RLS는 `USING(true)`로 `device_id`를 베어러 토큰처럼 신뢰한다. **공개 피드 조회는 `device_id`를 절대 select하지 않는다.** 내 글 판별은 `fetchMyAnswerId()` · `fetchMyReplyIds()`로 따로 조회.
- `question_answers`: `unique(question_date, device_id)` — 기기당 하루 1개. 작성·수정은 `upsert(onConflict: 'question_date,device_id')`.
  - **`ON CONFLICT DO UPDATE`여야 답글이 산다.** delete + insert로 바꾸면 수정할 때마다 답글이 cascade로 날아간다.
- `question_answer_replies`: `unique(answer_id, device_id)` — 원글 하나에 기기당 답글 1개. 1단계만(답글의 답글 없음). 부모 삭제 시 cascade.
  - **답글은 upsert하지 않는다.** 새 답글은 `insertPublicReply`(이미 있으면 23505 → `exists`), 수정은 `updatePublicReply`(답글 id + `device_id` 일치 행만, 없으면 `missing`). 하나의 upsert로 묶으면 답글 조회 실패로 내 답글을 모르는 채 띄운 새 작성창이 기존 답글을 덮어쓴다(#121). `id`를 유지하는 UPDATE라 공감은 수정해도 남는다.
- `like_count` · `report_count`는 트리거(`sync_*`)가 동기화한다. 클라이언트가 증감하지 않는다.
- 신고 테이블은 anon에게 **INSERT만**. 기기당 1건(PK `(answer_id, device_id)`), 중복은 23505 → 앱은 성공으로 처리. "내가 신고한 글"은 `moderation.ts`가 로컬에 기억한다.
- **자동 숨김**: `report_count`가 임계값에 닿으면 `hidden_at`이 세팅된다(답변 4 · 답글 3). 답글이 낮은 이유는 접힌 영역이라 노출이 적어서다.
  - 임계값은 트리거 함수(`sync_answer_report_count` 등) 안의 `hide_threshold` 상수 한 줄이다. 바꿀 땐 `create or replace function` 블록만 재실행하면 된다 — 트리거는 함수를 이름으로 참조한다.
  - 임계값을 낮추면 악용이 쉬워진다 — `device_id`가 재설치 시 재생성되므로 한 사람이 재설치를 반복해 아무 글이나 내릴 수 있다. 로그인 없이는 근본적으로 막을 수 없고, 복구가 SQL 두 줄이라는 점으로 상쇄한다.
- **숨김 필터는 RLS가 아니라 쿼리**(`.is('hidden_at', null)`)에 있다. RLS SELECT에 걸면 숨겨진 행이 upsert의 `ON CONFLICT` → UPDATE RLS에서 막혀 에러가 나고 삭제도 조용히 실패한다.
- 부모가 숨겨지면 답글은 트리거 없이 도달 불가가 된다(부모 id가 `.in()` 목록에 안 들어간다). 숨김 cascade 트리거를 달면 오신고 복구가 3단계가 되므로 달지 않았다.
- **허위신고 복구는 두 단계**: 신고 기록 `delete` + `hidden_at = null`. 숨김만 풀면 `report_count`가 임계값 이상으로 남아 다음 신고 1건에 즉시 재숨김된다.
- `author_hash` = `sha256(device_id || PEPPER)` 생성 컬럼(pgcrypto `digest`, PEPPER `'ohaasa-author-hash-v1'`). **답변·답글 테이블 간 바이트 단위로 같아야 한다** — 다르면 차단이 절반만 걸린다.
- "올린 날에만 수정"은 **앱 UI에서만 막는다**(`canEditAnswer()` · `canEditByCreatedAt`). RLS는 `USING(true)`라 서버는 허용한다. 조여야 하면 UPDATE 정책에 `created_at::date = current_date`.

### 모더레이션 (2026-10 추가, `20261001000000_community_safety.sql`)

- **서버 금칙어 필터**: `community_content_is_objectionable` + `guard_community_content` BEFORE 트리거(답변·답글). 본문이나 device_id가 바뀌는 INSERT/UPDATE만 검사, 걸리면 `P0001 COMMUNITY_CONTENT_REJECTED`.
  - **금칙어 목록이 SQL과 `packages/shared/src/lib/contentFilter.ts` 두 곳에 있다** — 손으로 맞춘다. AI 예시 스크립트도 TS 필터를 쓴다. 정규화: NFKC → 소문자 → 한글·영숫자 외 제거.
  - **"본문이 바뀔 때만" 조건을 바꾸면 신고 처리가 깨진다** — 기존 부적절 글의 `report_count` · `hidden_at` 갱신이 트리거에 막힌다.
- **제재**: `community_bans`. 제재된 기기의 쓰기는 `COMMUNITY_USER_BANNED`. 해당 행의 `hidden_at`은 클라이언트가 풀 수 없다.
- **검토 큐**: `community_moderation_events`. 신고 INSERT 트리거가 원문 스냅샷을 남긴다(삭제·cascade 후에도 남음). iOS 차단은 RPC `submit_community_block`으로도 들어온다.
  - 처리: `resolve_community_event(id, 'dismiss' | 'remove_and_ban', note)`. 신고만으로 자동 제재하지 않는다. `remove_and_ban`은 그 작성자의 모든 글을 숨기고 미처리 건도 함께 닫는다.
  - unique `(source, target_kind, target_id, reporter_device_id)`. 두 테이블은 anon/authenticated revoke, service_role에만 부여.
- **워크플로**
  - `community-moderation.yml` — 15분 cron, `vars.COMMUNITY_MODERATION_ENABLED == 'true'`일 때만. 미알림 pending을 Resend로 메일 발송, 12시간 넘은 미처리 건은 마지막 알림 1시간 뒤 재알림, 처리 후 90일 지난 이벤트 삭제. LLM 판정 없음.
  - `community-review-content.yml` — 이름과 달리 **AI 예시 답변을 생성한다.** 매일 KST 05:53. 합성 작성자 10명(별자리별), 첫 작성자 글에만 답글. 대상 날짜는 KST 오늘과 최신 방송일. 기본 켜짐, `COMMUNITY_REVIEW_CONTENT_ENABLED=false`로 끈다. 수동 실행 기본값은 dry_run.
    - 프롬프트는 `backend/prompts/community-writing.md` · `backend/skills/ohaasa-community-writing/references/*`에서 읽는다(docs의 "스크립트 안" 설명은 틀렸다).
    - 합성 작성자 UUID는 `seed-community-review.mjs`에 하드코딩(나머지는 sha256 파생). 숨겨지거나 제재된 예시는 자동 복구하지 않는다.

## 앱 규칙

- **로컬 우선**: 공개/비공개 무관하게 `questionAnswers.ts`(AsyncStorage)가 source of truth. 공개일 때만 서버에 미러링.
- **커뮤니티 날짜는 `latestDate`(방송일)**를 쓴다. 로컬 날짜를 쓰면 `unique(question_date, device_id)` 때문에 같은 날 피드가 둘로 갈라진다. 두 앱의 커뮤니티 탭은 `useCommunityDate`에서 확인된 방송일이 없으면 재시도를 제공한다. 공개 설정만 바꿔도 초안으로 처리한다. `useCommunityDraftDate`는 답변과 열린 답글 입력창들의 작성·저장 상태를 함께 추적한다. 답글 제출 실패 시 본문을 남기고 모든 초안이 해제되면 최신 방송일로 돌아간다. 답글 초안(새 답글 본문과 수정 중인 답글·본문)은 작성창이 아니라 화면의 `useReplyDrafts`(답변 id별, 방송일 단위)가 들고 있다 — 스레드 접기·새로고침·정렬·필터로 작성창이 언마운트돼도 다시 펼치면 수정 모드까지 복원되고, 남은 초안이 있으면 방송일을 유지한다. 저장·삭제 성공, 해당 답변 신고 성공, 작성자 차단 시 버린다. 내 답변을 삭제하거나 비공개로 저장하면 서버 행과 함께 답글 영역이 사라지므로 이전 답변 id의 초안도 버린다. 수정은 기한(`createdAt` 당일)이 지나거나 답글이 숨겨지면 버린다. 기한 판정은 `useReplyDrafts`가 렌더링마다 하므로 스레드가 접혀 있어도 새 방송일이 확인되는 시점에 방송일 유지가 풀린다. 화면에 다시 나타날 수 없는 답변·답글의 초안은 `DailyQuestionView`가 **끝난 조회 결과**로만 정리한다: 피드 `snapshot`(날짜·범위·id·상한 여부)이 전체 범위이고 잘리지 않았는데 답변이 없으면 서버에서 지워졌거나 숨겨진 것으로 보고, 답글 `fetchedFor`에 포함된 답변인데 내 답글 id가 달라졌거나 목록에 없으면 수정을 끝낸다. 조회 중·실패·필터 범위·상한 도달 결과로는 지우지 않는다. 그래서 `fetchRepliesForAnswers`·`fetchMyReplyIds`는 실패를 빈 결과로 삼키지 않고 던지며, `useAnswerReplies`는 실패하면 직전 답글을 유지한다. 내 답변은 신고 누적으로 숨겨져도 내 답변 카드와 스레드가 보이므로 공개 목록에 없다는 이유로 정리하지 않는다. 차단 시 정리는 초안에 기록한 답변 작성자(`author_hash`)로 찾으므로 필터 밖의 같은 작성자 답변도 포함된다. 두 앱 모두 빈 `author_hash`로는 차단하지 않고 안내한다. 새로고침 중 목록에서 잠깐 빠진 것만으로는 버리지 않는다.
- 질문: `getQuestionByDate(date)` — day-of-year 기준 순환(반복 주기를 길게).
- **별자리 없는 사용자는 공개 글 · 답글을 쓸 수 없다.** DB는 `zodiac_sign` NULL을 허용하지만(`20260919…`) 구버전 Android 보호용 임시 정책이다. "Android 1.8.0+ 보급 후 제거" 주석 참고.
- 수정 기한: 비공개는 언제든, 공개는 **올린 날에만**(판정 기준은 `date`가 아니라 `createdAt`). 이후엔 삭제만.

### 신고 · 차단

- **차단 키는 `author_hash`**(피드에 같이 내려간다). 해시로는 어떤 RLS도 통과할 수 없다.
- 차단 목록은 기기 로컬(`moderation.ts`). iOS는 추가로 `communityBlockQueue.ts`에 쌓아 RPC로 운영자 검토 요청을 보낸다(약관 동의 후 30초 주기 · 포그라운드 복귀 시 flush).
- **`author_hash`가 비어 있으면 차단을 건너뛴다.** `Set`에 `undefined`가 들어가면 해시 없는 글이 전부 사라진다.
- **신고는 낙관적이되 실패는 되돌린다** — 먼저 숨기고 서버 실패 시 숨김 취소 + 토스트. 실패를 삼키면 그 글은 영영 검토되지 않는다. "안 보고 싶다"는 차단이 담당한다.
- **차단 Set은 `useAnswerFeed`가 소유하고 `useAnswerReplies`는 넘겨받는다.** 각자 읽으면 답글에서 차단했을 때 그 사람의 답변 카드는 남는다.
- **Modal 중첩 금지**: `BottomSheet`는 닫기 애니메이션(240ms) 뒤에야 내부 Modal을 언마운트한다. 시트를 내리며 곧바로 다른 Modal을 띄우면 iOS가 조용히 무시한다. 시트 위에 뭔가 더 띄워야 하면 시트 안의 단계로 만든다(차단 확인 = `AnswerModerationSheet`의 `confirmBlock` 단계).
- `ConfirmDialog`가 둘(답변 삭제 · 답글 삭제)이다. 동시에 visible이면 iOS가 하나를 무시하므로 `pendingDeleteReplyId !== null && !deleteDialogVisible`로 막는다.
- **App Store 1.2(EULA)**: 공개 작성 화면에 무관용 고지 + 가이드라인 링크. 설정 > COMMUNITY에 가이드라인 · "차단한 사용자 N명 · 전체 해제"(해제 수단이 없으면 심사 문제). iOS는 추가로 앱 진입을 약관 동의 화면(`app/terms.tsx`, `Stack.Protected`, 버전 `communityTerms.ts`)으로 막는다. 답글 작성창엔 고지를 두지 않는다 — 답글 작성자는 전원 답변 작성 시 고지를 거쳤다.

### 답글

- **`reply_count` 비정규화 컬럼을 두지 않는다.** 배지는 "이 기기에 보이는 답글 수"여야 하는데 차단·로컬 숨김은 서버가 모른다. 하루치를 `fetchRepliesForAnswers(answerIds)` 한 번으로 받아 배지와 목록을 같은 배열에서 뽑는다.
- **이 설계는 피드 무페이지네이션 전제다.** `ANSWER_FETCH_LIMIT` · `REPLY_FETCH_LIMIT = 1000`이 한계선(도달 시 `console.warn`). 하루 답변이 ~400개를 넘으면 그 전에 `.in()`의 UUID 배열이 URL 길이 한계에 걸린다. 페이지네이션을 하면 답글은 지연 로딩, 배지용 `reply_count`가 다시 필요해진다.
- `fetchMyReplyIds`는 `hidden_at`을 **필터하지 않는다** — 숨겨진 내 답글이 있는데 작성창을 다시 열어주면 숨김을 우회한다. "숨겨졌어요 + 삭제" 안내만 남긴다.
  - 숨겨진 내 답글은 목록(`replies`)에 없고 내 답글 id(`myReplyIdByAnswer`)에만 있으므로, `deleteReply`는 목록에 없으면 내 답글 id로 답변을 찾아 지운다. 실패하면 내 답글 id만 되돌린다(목록에는 넣지 않는다). 지우면 새 작성창이 열린다.
    - **지우고 다시 쓰는 건 막지 않는다(#125에서 결정).** 신고 기록은 답글과 함께 지워지므로(`on delete cascade`) 새 답글은 신고 0건부터 세고 바로 공개된다. 같은 글을 반복해 올리면 그때마다 신고 당시 본문이 `community_moderation_events`에 쌓이므로 검토 큐와 `remove_and_ban`으로 막는다. 제재된 기기의 새 답글은 서버 트리거가 막는다. 앱에서만 막는 표시는 재설치·API로 우회되고 삭제는 공개 정책상 막을 수 없어 두지 않았다.
    - 삭제 응답이 `DELETE_WAIT_MS`보다 늦으면 그사이 새 답글 저장이 먼저 서버에 닿을 수 있다. 성공하면 지운 id를 목록·내 답글 id에서 한 번 더 빼고("이미 있음"으로 다시 들어왔을 수 있다), 실패하면 그 답변에 다른 내 답글 id가 있을 때 되돌리지 않는다.
- **저장은 낙관적이지 않다**(`saveReply(answerId, body, replyId)`) — `id` · `created_at` · `author_hash`가 서버 생성이라 `.select()`로 받아 끼운다. 삭제·공감·신고는 낙관적 + 롤백. 작성창은 새 답글이면 `replyId` 없이, 수정이면 고치던 답글 id로 저장한다.
  - `exists`: `fetchMyReply`로 기존 내 답글을 받아 목록·내 답글 id에 반영한다(숨겨진 답글은 목록에 넣지 않는다). 받아 오지 못하면 `refetch`하고, 화면은 고칠 수 있는지 모르므로 초안을 남긴 채 저장 실패로 안내한다. 받아 왔으면 `settleDraftOnMyReply` 규칙을 따른다.
  - `settleDraftOnMyReply`(화면): 내 답글이 이미 있는 답변의 새 답글 초안 정리 규칙. 본문이 같으면 이미 저장된 것으로 보고 비운다. 그 답글을 아직 고칠 수 있으면 본문을 수정으로 옮겨 사용자가 직접 저장하게 한다(수정을 먼저 만들고 초안을 비워야 작성자 기록이 남는다). 기한이 지났거나 숨겨졌으면 비우고 안내한다 — 새 답글은 답변당 하나라 더 쓸 수 없고, 작성창도 닫혀 남기면 보이지 않는 초안이 방송일을 붙잡는다.
  - 같은 규칙을 답글 조회가 끝났을 때도 적용한다: 조회 실패 중 새 작성창에 쓴 초안이 있는데 다시 조회해 보니 `fetchedFor`에 포함된 답변에 내 답글이 있으면 정리한다. 저장 요청 중인 답변은 건너뛰고, 저장이 끝나면 정리를 한 번 더 돌린다(그사이 조회가 끝나고 저장이 실패한 경우).
  - 조회 중에 저장·삭제가 있었으면 그 조회 결과는 버리고 다시 조회한다(훅의 쓰기 세대 번호 `writeGenRef`). 쓰기 전 상태를 읽은 결과를 반영하면 지운 내 답글이 되살아나 위 정리가 새로 쓰던 초안을 지운다. 삭제는 요청이 끝날 때 번호를 올린다. 삭제 요청 중에 도착한 조회 결과에서는 지우는 중인 답글을 빼고 반영한다 — 삭제 응답을 기다리면 응답이 끊겼을 때 새로고침이 끝나지 않는다. 새 답글 저장은 같은 답변의 삭제가 끝나기를 최대 10초 기다린다 — 삭제보다 먼저 서버에 닿으면 옛 답글에 막혀 `exists`가 되고 곧 지워질 답글이 되살아난다. 삭제가 실패하면 되돌린 내 답글을 확인된 것으로 두지 않도록 `fetchedFor`를 비우고 다시 조회한다 — 응답만 끊기고 서버에서는 지워졌을 수 있다.
  - `missing`: 다른 기기에서 지운 답글이다. 다시 만들지 않고 목록에서 빼며, 화면은 고치던 본문을 새 답글 초안으로 옮긴다.
- **본문 100자가 두 곳에** — SQL `check`와 `ReplyComposer.MAX_LENGTH`. 어긋나면 서버 거절이 `console.warn`으로만 남는다.
- **당겨서 새로고침**은 커뮤니티 단계에만. `refreshing`을 내릴 때 `sawBusyRef`를 거치는 이유: `refetch`는 tick만 올리는 동기 함수라 그 렌더의 `feedLoading`이 아직 `false`다.
- **키보드**: `TouchableWithoutFeedback onPress={Keyboard.dismiss}`는 `step === "answer"` 분기만 감싼다. iOS는 `behavior="padding"`이 포커스된 입력창을 스크롤해주지 않아 `measureInWindow` + `scrollTo`로 올린다. `androidKeyboardHeight`(Android 전용 패딩)와 `keyboardHeightRef`를 섞으면 iOS에서 이중 패딩.

### 내 답변 고정 카드 · 새 답글 배지

- 내 답변은 목록에서 빼고 상단 `MyAnswerCard`가 전담한다. 본문 · 공개여부 · 수정가능은 로컬, 공감 수 · 답글만 서버. 비공개면 `replies` prop 자체를 안 넘긴다.
- **`answerIds`는 `feedAnswers`가 아니라 `answers` 기준.** 다른 별자리 필터로 내 답변이 빠지면 `myAnswerId`를 따로 얹는다(`likeCount = null`로 숫자 숨김).
- **읽음 기준값은 `now()`가 아니라 본 답글의 `created_at`**(`replySeen.ts`). 기기 시계가 뒤처지면 방금 읽은 답글이 영영 새 답글로 남는다.
- 읽음 처리는 펼침 이벤트가 아니라 "펼쳐져 있는 동안"의 상태로 잡는다(`useNewReplyBadge`) — 새로고침으로 들어온 답글 때문.
- `replySeen.ts`를 `moderation.ts`와 나눈 이유: `clearModerationState()`가 열람 기록까지 지우면 차단만 풀었는데 배지가 되살아난다.
- 빈 피드 문구: 내 공개 답변이 있으면 "아직 다른 사람의 생각이 없어요", 없으면 "아직 남겨진 생각이 없어요".

## 열린 작업

- **답글 푸시 알림** — `question_answer_replies` INSERT 트리거 → Edge Function → 부모 `device_id`의 push token 조회. 서버에서만 판단 가능(피드에 `device_id`가 없다). Edge Function이 service_role로 읽으므로 GRANT 확인 필요.
- **피드 페이지네이션** — 위 "답글" 참고.

## 확인 필요 (버그 의심, 미수정)

- **Android는 공개 저장 실패를 무시한다** — 로컬에 먼저 쓰고 `upsertPublicAnswer` 결과를 보지 않는다(`apps/android/src/hooks/useQuestionAnswerForm.ts`). 금칙어 · 제재로 거절돼도 로컬엔 "공개"로 남는다. iOS는 서버 실패 시 로컬에도 저장하지 않는다.
