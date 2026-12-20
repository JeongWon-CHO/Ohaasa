begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

create table public.legacy_wich_dates (
  date date primary key,
  created_at timestamptz not null default now()
);
alter table public.legacy_wich_dates enable row level security;
revoke all on public.legacy_wich_dates from public, anon, authenticated, service_role;
grant select(date) on public.legacy_wich_dates to anon, authenticated;
grant select, insert on public.legacy_wich_dates to service_role;
create policy read_legacy_dates on public.legacy_wich_dates for select
  using (date <= (now() at time zone 'Asia/Tokyo')::date);

-- Keep the original V1 definition intact for removal of this temporary wrapper.
alter view public.resolved_horoscopes rename to resolved_horoscopes_v1_base;
create view public.resolved_horoscopes with (security_invoker = true) as
select b.* from public.resolved_horoscopes_v1_base b
where not exists (select 1 from public.legacy_wich_dates l where l.date=b.date)
union all
select v.date,v.zodiac_sign,v.zodiac_name,v.rank,v.advice,
  case when v.source='wich' then v.advice_ko || E'\n\n※ 오늘은 임시로 WICH 운세가 제공됩니다.'
       else v.advice_ko end,
  case when v.source='wich' then 'gogo' else v.source end,
  v.lucky_place,v.lucky_place_ko,v.lucky_item_ohaasa,v.lucky_item_ohaasa_ko,
  v.lucky_color,v.lucky_color_ko,v.lucky_item,v.lucky_item_ko,
  v.money_score,v.love_score,v.work_score,v.health_score,v.mezamashi
from public.resolved_horoscopes_v2 v join public.legacy_wich_dates l using(date)
where v.source in ('ohaasa','gogo','mezamashi','wich');

revoke all on public.resolved_horoscopes from public, anon, authenticated, service_role;
grant select on public.resolved_horoscopes to anon, authenticated, service_role;
commit;
