# Ohaasa AWS scheduler

정기 크롤링과 오전 알림 dispatcher를 GitHub Actions cron에서 분리한다.
모든 Scheduler는 첫 배포 시 `DISABLED` 상태다. 수동 검증과 기존 Supabase
Database Webhook 비활성화를 마친 뒤 명시적으로 활성화한다.
운영 전환 시 CloudFormation의 `NotificationScheduleState`와
`CrawlScheduleState` 파라미터를 각각 `ENABLED`로 변경한다.

## Secret

Secrets Manager에 다음 키를 가진 JSON secret을 만든다. 실제 값은 저장소나
SAM 설정 파일에 기록하지 않는다.

```json
{
  "SUPABASE_URL": "...",
  "SUPABASE_SERVICE_ROLE_KEY": "...",
  "OPENAI_API_KEY": "..."
}
```

## 스택별 빌드

저장소 루트에서 시작한다. Node 26을 지원하는 SAM CLI 1.175.0에서 확인했다.
두 빌드가 서로의 산출물을 지우지 않도록 출력 경로를 분리한다.

```sh
nvm install
nvm use
cd backend
npm ci
export PATH="$PWD/node_modules/.bin:$PATH"
cd ../infra/aws
sam build -t template.yaml -b .aws-sam/scheduler
sam build -t broadcast-template.yaml -b .aws-sam/broadcast
```

## 기존 운영 스택 업데이트

오전 알림이 끝난 뒤 운영 계정과 리전(ap-northeast-2)을 확인한다.
아래 명령은 infra/aws에서 실행한다. 기존 samconfig.toml을 덮어쓰지 않는다.
최초 설정 시에만 samconfig.toml.example을 복사하고, 기존 파일에는 누락된 환경만 추가한다.

1. CloudFormation에서 두 스택의 상태가 정상인지 확인한다. 각 스택의 현재
   ApplicationSecretsArn과 OpenAIModel을 해당 환경의 로컬 설정에 유지한다.
   설정 파일은 커밋하지 않는다.
2. 아래 조회 결과를 EventBridge Scheduler 실제 상태와 대조한다. 기본 스택은
   수집 1개와 알림 2개, 방송 스택은 수집 1개다. 불일치하거나 값이 없으면 중단한다.
   각 환경의 parameter_overrides에서 REPLACE_*_STATE를 조회한 ENABLED 또는
   DISABLED로 바꾼다. 기존에 꺼 둔 예약도 그대로 유지한다.

```sh
for stack in ohaasa-scheduler ohaasa-broadcast-collector; do
  aws cloudformation describe-stacks --region ap-northeast-2 --stack-name "$stack" \
    --query 'Stacks[0].Parameters[?ends_with(ParameterKey, `ScheduleState`)].[ParameterKey,ParameterValue]' --output table
done
```

Python 3.11 이상과 AWS CLI v2가 필요하다. 아래 검사와 배포 명령을 한 묶음으로 실행한다.
검사는 CloudFormation 파라미터만 읽으며 조회 실패, 설정 누락, 값 불일치 시 배포를 중단한다.
예약 자체의 수동 변경은 위 EventBridge 대조로 확인한다.

한 번에 한 스택만 업데이트한다. 변경 세트에서 대상 스택, 함수 목록, 예약 상태를 확인한다.
예상하지 않은 삭제·교체 또는 다른 스택 리소스가 보이면 승인을 거부한다.
기본 스택 검증이 끝난 뒤 방송 스택을 진행한다.

### 기본 스택

```sh
python3 scripts/check_schedule.py scheduler &&
sam deploy --config-file "$PWD/samconfig.toml" --config-env scheduler \
  --template-file .aws-sam/scheduler/template.yaml --stack-name ohaasa-scheduler --confirm-changeset
```

### 방송 스택

```sh
python3 scripts/check_schedule.py broadcast &&
sam deploy --config-file "$PWD/samconfig.toml" --config-env broadcast \
  --template-file .aws-sam/broadcast/template.yaml --stack-name ohaasa-broadcast-collector --confirm-changeset
```

### 각 스택의 업데이트 직후

- 위 조회와 실제 예약 상태 대조를 반복한다. 차이가 있으면 다음 배포를 중단하고
  해당 스택의 파라미터를 기록한 값으로 복구한 뒤 다시 확인한다.
- 기본 스택의 CrawlerFunction과 NotificationDispatcherFunction, 방송 스택의
  BroadcastCrawlerFunction을 각각 `{"dryRun":true}`로 호출한다. 해당 요청의
  CloudWatch `[runtime]` 로그에서 node와 nodeSupported가 각각 26.15.0 이상
  27 미만과 true인지 확인하고 호출 결과도 확인한다.
- 관리형 nodejs26.x는 패치 버전을 고정하지 않는다. 로그가 없거나 기준 미달이면
  후속 배포를 중단한다. 기준 미달 시 해당 스택의 직전 검증된 런타임과 코드로
  함께 되돌리고 예약 상태와 dry-run 결과를 다시 확인한다. 런타임 검사 자체는
  진행 중인 수집과 알림을 차단하지 않는다.

### 첫 정기 실행 확인

dry-run의 saved 응답만으로 실제 저장 성공을 판단하지 않는다. 첫 정기 실행 후
당일 resolved_horoscopes의 별자리 12개와 번역, 방송별 수집 결과, notification_log의
예정 슬롯 기록과 발송 결과를 확인한다. GitHub Actions의 monitor-update-time.yml은
오하아사·고고 원본 날짜를 기록한다. 기본 스택의 CloudWatch 경보는 상태 머신 실패,
Dispatcher 오류와 DLQ 적재를 감지한다. 예약 미실행이나 개별 기기 수신은 별도 확인이 필요하다.

## 최초 구축 전용

기존 운영 업데이트에서는 아래 절차를 반복하지 않는다. 신규 스택은 해당 환경의
모든 예약 파라미터를 DISABLED로 지정한다. 방송 스택은
[별도 구축 절차](../../.agents/notes/ops/daily-broadcast-collection.md)를 따른다.
신규 스택에만 기존 스택 조회 검사를 생략하고 해당 블록의 sam deploy 명령을 실행한다.

배포 후 순서는 다음과 같다.

1. Crawler Lambda를 dry-run으로 수동 호출한다.
2. 기존 Edge Function 소스와 `horoscope_notify` Webhook 설정을 백업한다.
3. Webhook을 비활성화하고 새 Edge Function을 배포한다. 함수의 `OHAASA_SERVICE_ROLE_KEY` secret에는 AWS dispatcher와 같은 운영 service role key를 설정한다.
4. Edge Function, notification dispatcher, Step Functions를 차례로 dry-run으로 확인한다.
5. SNS 알람 수신자를 설정하고 알림 Scheduler를 활성화한다.
6. 실제 알림 한 슬롯과 `notification_log`를 확인한다.
7. GitHub 기본 브랜치에서 `crawl-and-notify` cron만 제거하고 수동 실행은 유지한다.
8. Crawl Scheduler를 활성화하고 다음 05:30 실행을 확인한다.

GitHub workflow 파일은 즉시 삭제하지 않고 수동 복구용으로 남긴다.

개발 앱과 배포 앱이 같은 Supabase DB를 사용하므로 실제 전환 전에는
[`DEPLOYMENT.md`](./DEPLOYMENT.md)의 production-only 절차를 따른다.
