-- 기준선: 마이그레이션 도입 전에 대시보드·SQL Editor에서 손으로 만든 스키마.
--
-- ⚠️ 운영 DB에는 실행하지 않는다. 이미 있는 객체라 첫 `create table`에서 실패한다.
--    Supabase CLI 이력을 쓴다면 `supabase migration repair --status applied 20260101000000`로
--    적용된 것으로만 표시한다.
--
-- 근거: 2026-12-19 운영 DB 카탈로그 조회(테이블·제약·인덱스·RLS·정책·권한·트리거·함수).
-- 이 파일은 20260919000000 직전 상태를 재현한다. 뒤 마이그레이션이 이 위에서
-- 운영과 같은 최종 상태를 만든다:
--   - 20260919: question_answers · question_answer_replies.zodiac_sign NOT NULL 해제
--   - 20260922: user_devices 알림 시간 컬럼·제약·인덱스, notification_log 슬롯 컬럼과 복합 PK
--   - 20261001: 금칙어 · 신고 캡처 트리거(guard_community_content · capture_community_report)
--   - 20261002: service_role의 question_answers · question_answer_replies INSERT
--
-- 의도적으로 운영과 다르게 둔 것:
--   - TRUNCATE · REFERENCES · TRIGGER · MAINTAIN 권한은 재현하지 않는다.
--     대시보드 기본값으로 딸려온 것이고 PostgREST로는 쓸 수 없다. DML 권한만 재현한다.
--   - horoscopes의 Database Webhook 트리거 `horoscope_notify`는 넣지 않는다. 운영에서도 비활성(DISABLED)이고,
--     인자에 service_role 키가 그대로 박혀 있으며, 현재 Edge Function은 빈 본문을 400으로 거절한다
--     (알림은 AWS dispatcher가 보낸다 → .agents/notes/notifications.md).

create extension if not exists pgcrypto with schema extensions;

-- ── 운세 ─────────────────────────────────────────────────────────────

create table public.horoscopes (
  id uuid not null default gen_random_uuid(),
  date date not null,
  zodiac_sign text not null,
  zodiac_name text not null,
  rank smallint not null,
  advice text not null,
  created_at timestamptz not null default now(),
  advice_ko text,
  lucky_color text,
  lucky_item text,
  money_score smallint,
  love_score smallint,
  work_score smallint,
  health_score smallint,
  lucky_color_ko text,
  lucky_item_ko text,
  source text not null default 'ohaasa',
  lucky_place text,
  lucky_place_ko text,
  lucky_item_ohaasa text,
  lucky_item_ohaasa_ko text,
  constraint horoscopes_pkey primary key (id),
  constraint horoscopes_date_zodiac_sign_key unique (date, zodiac_sign),
  constraint horoscopes_rank_check check (rank >= 1 and rank <= 12),
  constraint horoscopes_money_score_check check (money_score >= 1 and money_score <= 6),
  constraint horoscopes_love_score_check check (love_score >= 1 and love_score <= 6),
  constraint horoscopes_work_score_check check (work_score >= 1 and work_score <= 6),
  constraint horoscopes_health_score_check check (health_score >= 1 and health_score <= 6),
  constraint horoscopes_source_check check (source in ('ohaasa', 'gogo')),
  constraint horoscopes_zodiac_sign_check check (zodiac_sign in (
    'aries', 'taurus', 'gemini', 'cancer', 'leo', 'virgo',
    'libra', 'scorpio', 'sagittarius', 'capricorn', 'aquarius', 'pisces'
  ))
);

create index idx_horoscopes_date on public.horoscopes (date desc);

alter table public.horoscopes enable row level security;
create policy horoscopes_anon_select on public.horoscopes for select to anon using (true);

revoke all on public.horoscopes from public, anon, authenticated, service_role;
grant select on public.horoscopes to anon;
grant select, insert, update, delete on public.horoscopes to service_role;

-- ── 기기 · 알림 ──────────────────────────────────────────────────────

create or replace function public.update_updated_at()
returns trigger
language plpgsql
as $function$
BEGIN
  NEW.updated_at = clock_timestamp();
  RETURN NEW;
END;
$function$;

create table public.user_devices (
  id uuid not null default gen_random_uuid(),
  device_id text not null,
  user_id uuid,
  zodiac_sign text not null,
  push_token text,
  platform text,
  notifications_enabled boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint user_devices_pkey primary key (id),
  constraint user_devices_device_id_key unique (device_id),
  constraint user_devices_platform_check check (platform in ('ios', 'android')),
  constraint user_devices_zodiac_sign_check check (zodiac_sign in (
    'aries', 'taurus', 'gemini', 'cancer', 'leo', 'virgo',
    'libra', 'scorpio', 'sagittarius', 'capricorn', 'aquarius', 'pisces'
  ))
);

create trigger user_devices_updated_at
  before update on public.user_devices
  for each row execute function public.update_updated_at();

alter table public.user_devices enable row level security;
-- upsert(ON CONFLICT DO UPDATE)는 INSERT · UPDATE · SELECT 정책이 모두 있어야 통과한다.
create policy user_devices_anon_insert on public.user_devices for insert to anon with check (true);
create policy user_devices_anon_select on public.user_devices for select to anon using (true);
create policy user_devices_anon_update on public.user_devices for update to anon using (true) with check (true);

revoke all on public.user_devices from public, anon, authenticated, service_role;
grant select, insert, update on public.user_devices to anon, authenticated;
grant select, insert, update, delete on public.user_devices to service_role;

-- 20260922에서 슬롯 컬럼이 붙고 PK가 (notification_type, date, scheduled_time)으로 바뀐다.
create table public.notification_log (
  date date not null,
  sent_at timestamptz not null default now(),
  constraint notification_log_pkey primary key (date)
);

alter table public.notification_log enable row level security;

revoke all on public.notification_log from public, anon, authenticated, service_role;
grant select, insert, delete on public.notification_log to service_role;

-- ── 커뮤니티 ─────────────────────────────────────────────────────────
-- author_hash의 PEPPER('ohaasa-author-hash-v1')는 바꾸지 않는다. 바꾸면 모든 차단 목록이 무효가 된다.
-- 답변 · 답글 두 테이블의 식이 바이트 단위로 같아야 차단이 양쪽에 걸린다.

create table public.question_answers (
  id uuid not null default gen_random_uuid(),
  question_date date not null,
  device_id uuid not null,
  zodiac_sign text not null,
  body text not null,
  like_count integer not null default 0,
  created_at timestamptz not null default now(),
  author_hash text generated always as (
    encode(extensions.digest(device_id::text || 'ohaasa-author-hash-v1', 'sha256'), 'hex')
  ) stored,
  report_count integer not null default 0,
  hidden_at timestamptz,
  constraint question_answers_pkey primary key (id),
  constraint question_answers_question_date_device_id_key unique (question_date, device_id),
  constraint question_answers_body_check check (char_length(body) >= 1 and char_length(body) <= 120)
);

create index question_answers_date_sign_idx on public.question_answers (question_date, zodiac_sign);
create index question_answers_visible_idx on public.question_answers (question_date, zodiac_sign)
  where hidden_at is null;

create table public.question_answer_likes (
  answer_id uuid not null,
  device_id uuid not null,
  created_at timestamptz not null default now(),
  constraint question_answer_likes_pkey primary key (answer_id, device_id),
  constraint question_answer_likes_answer_id_fkey foreign key (answer_id)
    references public.question_answers (id) on delete cascade
);

create table public.question_answer_reports (
  answer_id uuid not null,
  device_id uuid not null,
  reason text not null,
  created_at timestamptz not null default now(),
  constraint question_answer_reports_pkey primary key (answer_id, device_id),
  constraint question_answer_reports_answer_id_fkey foreign key (answer_id)
    references public.question_answers (id) on delete cascade,
  constraint question_answer_reports_reason_check check (reason in ('abuse', 'spam', 'sexual', 'other'))
);

create table public.question_answer_replies (
  id uuid not null default gen_random_uuid(),
  answer_id uuid not null,
  device_id uuid not null,
  zodiac_sign text not null,
  body text not null,
  like_count integer not null default 0,
  report_count integer not null default 0,
  hidden_at timestamptz,
  author_hash text generated always as (
    encode(extensions.digest(device_id::text || 'ohaasa-author-hash-v1', 'sha256'), 'hex')
  ) stored,
  created_at timestamptz not null default now(),
  constraint question_answer_replies_pkey primary key (id),
  constraint question_answer_replies_answer_id_device_id_key unique (answer_id, device_id),
  constraint question_answer_replies_answer_id_fkey foreign key (answer_id)
    references public.question_answers (id) on delete cascade,
  constraint question_answer_replies_body_check check (char_length(body) >= 1 and char_length(body) <= 100)
);

create index question_answer_replies_visible_idx on public.question_answer_replies (answer_id, created_at)
  where hidden_at is null;

create table public.question_answer_reply_likes (
  reply_id uuid not null,
  device_id uuid not null,
  created_at timestamptz not null default now(),
  constraint question_answer_reply_likes_pkey primary key (reply_id, device_id),
  constraint question_answer_reply_likes_reply_id_fkey foreign key (reply_id)
    references public.question_answer_replies (id) on delete cascade
);

create table public.question_answer_reply_reports (
  reply_id uuid not null,
  device_id uuid not null,
  reason text not null,
  created_at timestamptz not null default now(),
  constraint question_answer_reply_reports_pkey primary key (reply_id, device_id),
  constraint question_answer_reply_reports_reply_id_fkey foreign key (reply_id)
    references public.question_answer_replies (id) on delete cascade,
  constraint question_answer_reply_reports_reason_check check (reason in ('abuse', 'spam', 'sexual', 'other'))
);

-- 카운트 동기화. 자동 숨김 임계값: 답변 4건 · 답글 3건. 함수 본문은 운영과 바이트 단위로 같다.

create or replace function public.sync_answer_like_count()
returns trigger
language plpgsql
security definer
as $function$
begin
  if TG_OP = 'INSERT' then
    update public.question_answers set like_count = like_count + 1 where id = new.answer_id;
  elsif TG_OP = 'DELETE' then
    update public.question_answers set like_count = greatest(like_count - 1, 0) where id = old.answer_id;
  end if;
  return null;
end;
$function$;

create or replace function public.sync_answer_report_count()
returns trigger
language plpgsql
security definer
as $function$
declare
  target_id uuid := coalesce(new.answer_id, old.answer_id);
  next_count int;
  hide_threshold constant int := 4;
begin
  select count(*) into next_count
    from public.question_answer_reports
   where answer_id = target_id;

  update public.question_answers
     set report_count = next_count,
         -- 한 번 숨겨진 글은 신고가 취소돼도 자동 복구하지 않는다 (해제는 수동 검토 후).
         hidden_at = case
           when next_count >= hide_threshold and hidden_at is null then now()
           else hidden_at
         end
   where id = target_id;

  return null;
end;
$function$;

create or replace function public.sync_reply_like_count()
returns trigger
language plpgsql
security definer
as $function$
begin
  if TG_OP = 'INSERT' then
    update public.question_answer_replies set like_count = like_count + 1 where id = new.reply_id;
  elsif TG_OP = 'DELETE' then
    update public.question_answer_replies set like_count = greatest(like_count - 1, 0) where id = old.reply_id;
  end if;
  return null;
end;
$function$;

create or replace function public.sync_reply_report_count()
returns trigger
language plpgsql
security definer
as $function$
declare
  target_id uuid := coalesce(new.reply_id, old.reply_id);
  next_count int;
  hide_threshold constant int := 3;
begin
  select count(*) into next_count
    from public.question_answer_reply_reports
   where reply_id = target_id;

  update public.question_answer_replies
     set report_count = next_count,
         -- 한 번 숨겨진 답글은 신고가 취소돼도 자동 복구하지 않는다 (해제는 수동 검토 후).
         hidden_at = case
           when next_count >= hide_threshold and hidden_at is null then now()
           else hidden_at
         end
   where id = target_id;

  return null;
end;
$function$;

create trigger trg_answer_like_count
  after insert or delete on public.question_answer_likes
  for each row execute function public.sync_answer_like_count();
create trigger trg_answer_report_count
  after insert or delete on public.question_answer_reports
  for each row execute function public.sync_answer_report_count();
create trigger trg_reply_like_count
  after insert or delete on public.question_answer_reply_likes
  for each row execute function public.sync_reply_like_count();
create trigger trg_reply_report_count
  after insert or delete on public.question_answer_reply_reports
  for each row execute function public.sync_reply_report_count();

-- RLS: 쓰기 정책이 USING(true)라 device_id를 아는 사람은 누구의 행이든 고칠 수 있다(→ AGENTS.md 보안 불변식).
alter table public.question_answers enable row level security;
alter table public.question_answer_likes enable row level security;
alter table public.question_answer_reports enable row level security;
alter table public.question_answer_replies enable row level security;
alter table public.question_answer_reply_likes enable row level security;
alter table public.question_answer_reply_reports enable row level security;

create policy question_answers_anon_select on public.question_answers for select to anon using (true);
create policy question_answers_anon_insert on public.question_answers for insert to anon with check (true);
create policy question_answers_anon_update on public.question_answers for update to anon using (true) with check (true);
create policy question_answers_anon_delete on public.question_answers for delete to anon using (true);

create policy answer_likes_anon_select on public.question_answer_likes for select to anon using (true);
create policy answer_likes_anon_insert on public.question_answer_likes for insert to anon with check (true);
create policy answer_likes_anon_delete on public.question_answer_likes for delete to anon using (true);

-- 신고는 INSERT만. SELECT를 열면 신고자 device_id가 노출된다.
create policy answer_reports_anon_insert on public.question_answer_reports for insert to anon with check (true);

create policy answer_replies_anon_select on public.question_answer_replies for select to anon using (true);
create policy answer_replies_anon_insert on public.question_answer_replies for insert to anon with check (true);
create policy answer_replies_anon_update on public.question_answer_replies for update to anon using (true) with check (true);
create policy answer_replies_anon_delete on public.question_answer_replies for delete to anon using (true);

create policy reply_likes_anon_select on public.question_answer_reply_likes for select to anon using (true);
create policy reply_likes_anon_insert on public.question_answer_reply_likes for insert to anon with check (true);
create policy reply_likes_anon_delete on public.question_answer_reply_likes for delete to anon using (true);

create policy reply_reports_anon_insert on public.question_answer_reply_reports for insert to anon with check (true);

revoke all on
  public.question_answers, public.question_answer_likes, public.question_answer_reports,
  public.question_answer_replies, public.question_answer_reply_likes, public.question_answer_reply_reports
from public, anon, authenticated, service_role;

grant select, insert, update, delete on public.question_answers, public.question_answer_replies to anon;
grant select, insert, delete on public.question_answer_likes, public.question_answer_reply_likes to anon;
grant insert on public.question_answer_reports, public.question_answer_reply_reports to anon;

-- service_role: 백업용 SELECT. 답변 · 답글 INSERT는 20261002에서 붙는다.
grant select on
  public.question_answers, public.question_answer_likes, public.question_answer_reports,
  public.question_answer_replies, public.question_answer_reply_likes, public.question_answer_reply_reports
to service_role;
