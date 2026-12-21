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
-- A failed verification rolls back this call's insert, never an earlier activation.
create function public.activate_legacy_wich(p_date date) returns jsonb
language plpgsql volatile security invoker set search_path = '' as $$
declare
  today date := (now() at time zone 'Asia/Seoul')::date;
  winner text;
  matched integer;
begin
  if p_date is null or p_date not in (today, today + 1) then
    raise exception 'legacy date must be today or tomorrow';
  end if;
  if not exists (select 1 from public.horoscope_sources where source='wich' and enabled) then
    raise exception 'WICH disabled';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(20261219, p_date - date '2000-01-01');
  select source into winner from public.resolved_horoscopes_v2 where date=p_date limit 1;
  if winner <> 'wich' or exists (
    select 1 from public.daily_horoscope_sources where date=p_date and source <> 'wich'
  ) then
    return jsonb_build_object('result','normal source available');
  end if;
  -- PK, rank uniqueness and table checks guarantee the full zodiac/rank set.
  if (select count(*) from public.wich_horoscopes where date=p_date) <> 12 then
    raise exception 'incomplete WICH';
  end if;
  insert into public.legacy_wich_dates(date) values (p_date) on conflict(date) do nothing;
  if p_date > today then
    if exists (select 1 from public.resolved_horoscopes where date=p_date)
       or exists (select 1 from public.resolved_horoscopes_v2 where date=p_date) then
      raise exception 'future visibility verification failed';
    end if;
    return jsonb_build_object('result','scheduled','count',12);
  end if;

  select count(*) into matched
  from public.wich_horoscopes w
  join public.resolved_horoscopes_v2 v using(date,zodiac_sign,rank)
  join public.resolved_horoscopes l using(date,zodiac_sign,rank)
  where w.date=p_date and v.source='wich' and l.source='gogo'
    and v.advice_ko=w.advice_ko
    and l.advice_ko=w.advice_ko || E'\n\n※ 오늘은 임시로 WICH 운세가 제공됩니다.';
  if matched <> 12 or (select count(*) from public.resolved_horoscopes where date=p_date) <> 12 then
    raise exception 'V1/V2 verification failed';
  end if;
  return jsonb_build_object('result','verified','source','wich','count',matched);
end;
$$;
revoke all on function public.activate_legacy_wich(date) from public, anon, authenticated;
grant execute on function public.activate_legacy_wich(date) to service_role;
commit;
