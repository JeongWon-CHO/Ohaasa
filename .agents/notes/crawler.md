# 크롤러 · 번역 · 운세 데이터

> 2026-12-18 코드 기준으로 작성. 코드와 다르면 코드가 맞다 — 이 파일을 고칠 것.

## 트리거

AWS 스택이 두 개다. 둘 다 `ScheduleExpressionTimezone: Asia/Seoul`.

- **`ohaasa-scheduler`** (`infra/aws/template.yaml`)
  - `CrawlSchedule` `cron(30 5 * * ? *)` → Step Functions(`state-machine.asl.json`).
  - CheckDryRun → FirstCrawl → (stale·partial이면 1200초 대기) → Second → (1200초) → Third → 그래도 안 되면 `NoFreshData` Fail.
  - 각 크롤 Task는 `States.TaskFailed` 포함 3회 재시도(10초부터 배수).
  - 성공 시 `DispatchDueNotifications`가 dispatcher Lambda를 호출한다. 이 단계의 Catch는 모든 오류를 Succeeded로 넘긴다.
  - 템플릿 기본값은 스케줄 `DISABLED`. 운영에서 켜져 있는지는 코드로 알 수 없다.
- **`ohaasa-broadcast-collector`** (`infra/aws/broadcast-template.yaml`)
  - `cron(5,25,45 6-7 * * ? *)` → `broadcast-crawl-handler`. Scheduler·Lambda 재시도 0회.
  - `gogo_horoscopes` · `mezamashi_horoscopes`에만 쓴다.
  - **이 스택을 `ohaasa-scheduler` 스택에 배포하면 안 된다.** 두 크롤러를 같은 스케줄로 동시에 돌리지 않는다(`infra/aws/DEPLOYMENT.md`).

GitHub Actions:

- `crawl-and-notify.yml` — `workflow_dispatch` 전용 비상 경로. `npx tsx src/main.ts`, exit 2면 20분 간격 2회 재시도. **이름과 달리 알림은 보내지 않는다.**
- `monitor-update-time.yml` — KST 06:00–07:30 10분마다 오하아사·고고 원본 날짜를 로그로만 남긴다(DB 쓰기 없음).

## 소스

| 소스 | 원본 | 역할 |
| --- | --- | --- |
| asahi (오하아사) | `https://www.asahi.co.jp/data/ohaasa2020/horoscope.json` (`crawler/fetcher.ts`) | 평일 메인 |
| gogo (グッド!モーニング) | `tv-asahi.co.jp/goodmorning/uranai/` HTML (`gogo/fetcher.ts`) | 평일엔 오하아사 행에 색상·점수 병합, **주말(토·일) 메인**(`source='gogo'`) |
| mezamashi | 후지TV 공식 JSON | 평일·토요일 대체 |
| wich | wich.co.jp/uranai/unsei/today/ · tomorrow/ | 매일 05:30 기존 Lambda에서 병렬 수집. 페이지 날짜가 오늘인 경우만 사용한다. 12개 본문·색상·아이템을 번역하고 연애·직장·금전 별점(5점 만점)을 함께 저장한다. 건강운 및 개운 행동 제외 |

- 평일/주말 판정은 JST 요일(`isWeekendJST()`, `main.ts`). 원본 날짜가 오늘과 다르면 stale.
- **주말엔 `--force`여도 stale gogo를 저장하지 않는다**(`main.weekend.test.ts`).
- gogo 날짜의 연도는 오늘의 연도로 채운다(`gogo/source.ts`) — 연말연시에 어긋날 수 있다(추정, 미검증).

## 저장

- 메인 크롤러 → `horoscopes` upsert(`onConflict: date,zodiac_sign`). **`(date, zodiac_sign)`이 UNIQUE라 같은 날 소스별로 따로 저장되지 않는다**(PK는 `id`). `source`는 `ohaasa` · `gogo`만 허용한다(CHECK).
  - 필드: `date · zodiac_sign · zodiac_name · rank · advice · advice_ko · source` + `lucky_*` · `*_score`.
- 주말 대체 경로 → `mezamashi_horoscopes`.
- **`resolved_horoscopes_v2`** (20261219000000_wich.sql) — 날짜별 한 소스만 노출한다.
  - 완전 = 12개 별자리 · 12개 서로 다른 rank · advice 비어 있지 않음 · 날짜 ≤ JST 오늘.
  - 2026-12-19부터 평일 ohaasa → mezamashi → wich, 토요일 gogo → mezamashi → wich, 일요일 gogo → wich. 이전 이력은 기존 규칙을 유지한다.
  - gogo_horoscopes는 참조하지 않는다. 2026-12-19부터 번역 12개도 필수다.

## 번역

- OpenAI Chat Completions, 호출당 20초 타임아웃, SDK 재시도 0. advice에 일본어가 남으면 최대 3회 재시도(`translator/translate.ts`).
- 모델: 템플릿·워크플로는 `gpt-4o`를 넘긴다. `OPENAI_MODEL`이 없으면 코드 기본값(`translate.ts`).
- **skip 조건**(`main.ts`): 같은 `(date, zodiac_sign)` 행이 있고 · 원문 advice가 같고 · `advice_ko`가 not null이고 · `containsJapanese(advice_ko)`가 false. 주말 경로는 `source='gogo'` 필터가 더 붙는다.
- gogo · mezamashi 테이블은 필드별로 같은 규칙. mezamashi는 사과문·거절 패턴, 길이, 색상 사전 검증까지 한다(`mezamashi/translator.ts`).
- **gogo는 기존 번역 조회가 실패하면 저장을 중단한다**(`gogo/pipeline.ts`) — 기존 번역을 덮어쓰지 않으려는 의도.

## 함정

- **"완전성" 조건이 세 곳에 복제돼 있다** — SQL 뷰, `lambda/crawl-handler.ts`의 partial 판정(12행 모두 `advice_ko`), Edge Function의 발송 준비 판정. 하나만 바꾸면 어긋난다. 뷰는 실제 PostgreSQL(PGlite)로 검증하는 테스트가 있다(`mezamashi/resolved-view.test.ts`).
- 06시 전에 대체 소스만 준비되면 partial로 주 방송 재시도를 유지한다. 06시에는 별도 스케줄러가 준비된 출처로 발송한다.
- CLI 종료 코드: 크롤 실패 exit 1, 데이터 없음 exit 2(`main.ts`). Lambda는 상태를 반환하거나 throw한다.
- `lambda/runtime.ts`의 Node 버전 검사는 `backend/package.json`의 `engines`와 일치해야 한다.
- `ops/daily-broadcast-collection.md`의 "Today's Cat fallback" 기록은 낡았다 — 해당 경로는 제거됐다(`gogo/source.ts`).

## 앱이 읽는 곳

- **화면의 날짜(`DatePill` 등)는 "오늘"이 아니라 방송 기준일(`date` 컬럼)을 표시한다.** 크롤 전·주말에는 실제 오늘과 다를 수 있다.

- 메인·날짜 목록: `resolved_horoscopes_v2`(shared `useHoroscope.ts` · `useAvailableHoroscopeDates.ts` · `lib/latestBroadcast.ts`)
- 통계 추이·월 목록: `horoscopes` + `.eq('source','ohaasa')` — 주말은 추이에서 빠진다.
- 방송별 화면은 horoscope_sources 목록과 broadcast_horoscopes_v2를 사용한다. 고고는 메인과 독립된 gogo_horoscopes에서 읽는다.

## 구버전 WICH 수동 지원

- WICH는 기본 비활성이다. 번역·재배포 허락을 확보한 뒤 horoscope_sources에서 wich 행의 enabled를 true로 바꿔야 자동·수동 수집이 가능하다. 비활성일 때는 외부 요청과 유료 번역을 건너뛴다. 미등록일의 V1은 기존 선택 규칙을 유지하므로 대체 출처 푸시와 앱 조회가 다를 수 있다. 수동 등록은 WICH 대상이며 메자마시가 이미 선택된 날은 신규 등록하지 않는다.

- WICH 번역·재배포 허락을 확인한 뒤 사용한다. 이 명령은 자동 실행되지 않으며 알림을 발송하거나 출처를 고정하지 않는다.
- backend에서 KST 오늘 또는 내일에 대해 `npm run wich:legacy -- --date 2026-12-27 --dry-run`으로 확인한다. 저장된 번역이 없으면 원문 날짜와 항목만 검증한다. 유료 번역과 DB 쓰기는 생략한다.
- 실제 실행은 같은 명령에서 `--dry-run`을 뺀다. WICH 12행을 재사용하거나 수집·번역한 뒤 activate_legacy_wich RPC가 날짜 등록과 검증을 한 트랜잭션으로 처리한다. 검증 실패 시 이번 등록은 롤백되며 이미 저장된 WICH 원본과 이전 등록은 유지된다. horoscopes는 수정하지 않는다.
- `--status`는 저장·등록·선택 상태만 조회한다. 전날에는 scheduled로 종료하며 당일 같은 명령을 플래그 없이 다시 실행하면 V1/V2 12건과 안내 문구를 비교한다. 이미 등록된 날짜에 중복 쓰지 않는다.
- V1 앱은 WICH를 고고의 6점 UI에 원점수 그대로 표시한다. horoscopes를 직접 읽는 더 오래된 앱에는 적용되지 않는다.

- 구버전 지원 기간에는 금요일에 토요일분, 토요일에 일요일분을 수동 등록하고 대상일에 재확인한다. 등록은 V1을 V2에 연결하며 출처를 강제하지 않는다. 미등록 평일에는 메자마시·WICH로 발송해도 V1은 비거나 나중에 올라온 오하아사를 보여줄 수 있다. 자동 등록은 하지 않는다.

## WICH 단독 경보

실수집에서 WICH 오류 또는 당일 데이터 미확인(stale) 시 Lambda가 CloudWatch EMF로 Ohaasa/Crawler의 WichCollectionFailure를 기록한다. 5분 합계 1건부터 기존 AlertTopic으로 경보를 보낸다. 재시도마다 다시 경보가 발생할 수 있다. 비활성·dry-run은 제외하며 메인 수집 결과는 유지한다.
