# 통계 · 운세 리뷰 · 기록 탭 · 운세 캐시

## 통계 화면

- `stats.tsx`는 orchestration만, UI 섹션은 `src/components/stats/`.
- **`useHoroscopeTrends`는 Android · iOS가 사실상 다른 구현이다.** 한쪽만 고치기 쉽다. 둘 다 `horoscopes`에 `.eq('source','ohaasa')`를 걸어 읽으므로 **주말은 추이에서 빠진다**(설계 의도로 추정).
- 기간은 `7d · 14d · 월간`. 헤더의 세 번째 토글은 기간 선택이 아니라 `MonthSelectSheet`를 여는 버튼("어느 달?"을 먼저 묻는다).
  - 월간 키: Android `"m:2026-08"`, **iOS `"month:2026-08"`**. 객체가 아니라 문자열인 이유는 state 비교 · deps · Map 키를 그대로 쓰기 위해서.
  - 월간은 캘린더 경계라 `takeWindow()`(개수 slice)를 안 태운다 — 31일 달에 `slice(-30)`이면 1일치가 빠진다. 버퍼도 없다(지난달 말일이 섞인다).
  - 일수 기간은 `CUTOFF_BUFFER_DAYS = 3`으로 크론 미실행 날 대응.
- **화살표 기준이 기간마다 다르다** — 일수 기간은 같은 길이 윈도우를 하루 앞당겨 재계산한 전날 대비, 월간은 전월 평균 대비(그래서 2개월치 약 744행을 받는다). 캡션은 `trendBaselineLabel()`. 기준은 원본 순위가 아니라 기간 평균 공동 등수(`roundedRank`)의 변화.
- 캐시: Android `pastMonthCache`(지난 달만, `isPastMonth()`가 경계 — 이번 달은 매일 늘어난다), iOS `rangeCache`(끝난 구간).
- 월 목록: Android `useAvailableHoroscopeMonths(enabled)`는 **시트를 열기 전엔 조회하지 않는다**. `zodiac_sign='aries'`만 세고 `PAGE=500` 페이지네이션. iOS는 `MonthSelectSheet`가 visible일 때 shared `fetchHoroscopeDates`.
- 매달 1일 크론 전엔 이번 달 row가 0개 — `RankingCard` "데이터가 아직 없어요", `ChartCard`는 7일 미만 플레이스홀더.
- **등수 표시**: 기본 `roundedRank`(반올림값이 같으면 공동 등수 후 번호 스킵 — 3.4·6.1·6.8 → 1/2/2/4위), 자세히 모드 `exactRank` + 소수 1자리. `detailMode`는 저장 안 함. 공유 카드는 항상 정수.

## 운세 리뷰

- AsyncStorage 로컬 전용(`ohaasa:daily_reviews:v1`, id = `{date}:{zodiacSign}`, shared `lib/dailyReviews.ts`). `syncedAt/remoteId`는 미래 서버 동기화용 예약 필드.
- 키보드: Android `keyboardDidShow`로 높이 직접 관리, iOS `KeyboardAvoidingView behavior="padding"`.
- `date` URL 파라미터로 특정 날짜 진입. 날짜는 항상 fallback 체인을 거쳐 Supabase 조회가 실패해도 기존 리뷰를 열 수 있다.
- iOS 진입점은 통계의 `ReviewDetailSheet`(`router.push('/daily-review')`)뿐이다(#105에서 일기 탭 바로가기 제거).

## 기록 탭

- `useReviewHistory`는 `useFocusEffect`로 진입·복귀 시 자동 리로드. `useQuestionAnswerHistory`는 화면 이동 없이 삭제가 일어나므로 수동 `refetch()`도 노출.
- 오늘의 질문은 별도 탭 없이 캘린더에 리뷰와 구분되는 보조 마커로.
- 바 차트 width는 percentage string 타입 에러 회피로 `flex: count` / `flex: maxCount - count`.

## 운세 캐시 (shared, #102)

- V1 영속 캐시를 복원할 때만 lastBroadcast.ts에서 기존 세 방송사의 표시 설정을 보완한다. V2에는 서버 설정을 사용한다.

- `useHoroscope`는 명시 컬럼으로 `resolved_horoscopes_v2`를 읽는다. 모듈 `rowCache`(60초 TTL) + `inFlight` 중복 제거 + `latestBroadcast` 공유 캐시 + AsyncStorage 영속 캐시(`ohaasa:last-broadcast:v2`).
- V2 캐시가 없을 때만 v1 캐시를 임시로 읽는다. 신규 출처도 같은 날짜·출처의 별자리와 순위 12개를 검증한다. 화면과 공유는 source_config를 함께 저장하고 설정이 없으면 오늘의 운세로 표시한다. 신규 리뷰는 작성 당시 이름을 보존한다.
- **`completeBroadcast()`가 12행 검증을 통과해야만 영속 캐시에 저장한다.** 컬럼을 추가하면 `HOROSCOPE_COLUMNS`와 `types/horoscope.ts`를 함께 고친다.
- 빈 결과는 캐시하지 않는다. 날짜 지정 조회는 영속 캐시로 대체하지 않는다.
- `isBroadcastFresh`: KST 05:00 이전에 받은 캐시는 05:00이 지나면 무효.
- 홈에서 과거 날짜를 선택해도 컨텍스트의 최신 방송일 확인은 계속한다. 홈 조회에서 확인한 방송일 변경도 `latestBroadcast` 구독으로 공유한다.
- 최신 방송을 기다리는 동안 KST 05:00부터 60초마다 확인한다. 오늘 대체 운세도 source_pinned가 true면 다음 날 05시까지 대기한다.

## egress (무료 티어 5GB/월)

2026-08-18 실측 약 1GB/월, 당시 추정 한도 DAU 약 1,200. 그때 지적된 원인의 현재 상태:

| 원인 | 상태 |
| --- | --- |
| `useHoroscope`의 `select('*')` | 해결 (명시 컬럼) |
| 화면별 독립 fetch | 대부분 해결 (모듈 캐시 · inFlight) |
| `HoroscopeDateSheet` 항상 마운트로 120행 조회 | 두 앱 모두 열 때만 V2의 1위 행을 최대 7개 조회한다. 최신 방송일이 바뀌면 목록을 다시 읽는다. 목록이 뒤처지면 확인된 최신일을 화면에 보완하고 다음 개방 시 재조회한다. 목록이 더 최신이면 공유 캐시를 갱신하고 진행 중이던 최신 조회의 늦은 이전 날짜 응답은 무시한다. |
| `useHoroscopeTrends`가 `compareSign` 토글마다 전 기간 재조회 | iOS 해결(`useMemo` 파생), **Android 미해결** |
| (신규) 방송 대기 중 60초 폴링 | 감안 필요 |
