begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

create table public.wich_horoscopes (
  date date not null,
  zodiac_sign text not null check (zodiac_sign in ('aries','taurus','gemini','cancer','leo','virgo','libra','scorpio','sagittarius','capricorn','aquarius','pisces')),
  zodiac_name text not null,
  rank integer not null check (rank between 1 and 12),
  advice text not null check (advice ~ '[^[:space:]]'),
  advice_ko text not null check (advice_ko ~ '[^[:space:]]'),
  lucky_color text not null check (lucky_color ~ '[^[:space:]]'),
  lucky_color_ko text not null check (lucky_color_ko ~ '[^[:space:]]'),
  lucky_item text not null check (lucky_item ~ '[^[:space:]]'),
  lucky_item_ko text not null check (lucky_item_ko ~ '[^[:space:]]'),
  love_score integer not null check (love_score between 1 and 5),
  money_score integer not null check (money_score between 1 and 5),
  work_score integer not null check (work_score between 1 and 5),
  created_at timestamptz not null default now(),
  primary key (date,zodiac_sign),
  unique(date,rank) deferrable initially deferred
);

create table public.horoscope_sources (
  source text primary key check (source ~ '^[a-z][a-z0-9_-]{0,63}$'),
  source_label text not null check (source_label ~ '[^[:space:]]'),
  display_type text not null default 'standard',
  score_max smallint check (score_max between 1 and 10),
  show_lucky_color boolean not null default false,
  show_lucky_item boolean not null default false,
  show_scores boolean not null default false check (not show_scores or score_max is not null),
  show_in_picker boolean not null default true,
  sort_order integer not null,
  enabled boolean not null default false
);
insert into public.horoscope_sources values
  ('ohaasa','오하아사','standard',null,false,true,false,true,1,true),
  ('gogo','고고별자리','standard',6,true,true,true,true,2,true),
  ('mezamashi','메자마시','mezamashi',null,false,false,false,true,3,true),
  ('wich','WICH','standard',5,true,true,true,true,4,false);
alter table public.horoscope_sources enable row level security;
revoke all on public.horoscope_sources from public, anon, authenticated, service_role;
grant select on public.horoscope_sources to anon, authenticated, service_role;
create policy read_sources on public.horoscope_sources for select using (enabled);

-- One immutable decision per date, shared across concurrent notification batches.
create table public.daily_horoscope_sources (
  date date primary key,
  source text not null references public.horoscope_sources(source),
  pinned_at timestamptz not null default now()
);
alter table public.wich_horoscopes enable row level security;
alter table public.daily_horoscope_sources enable row level security;
revoke all on public.wich_horoscopes, public.daily_horoscope_sources from public, anon, authenticated, service_role;
grant select on public.wich_horoscopes, public.daily_horoscope_sources to anon, authenticated, service_role;
grant insert,update on public.wich_horoscopes to service_role;
grant insert on public.daily_horoscope_sources to service_role;
-- Keep display metadata for pinned days even after collection stops.
create policy read_pinned_wich_config on public.horoscope_sources for select
  using (source='wich' and exists (
    select 1 from public.daily_horoscope_sources d where d.source='wich'
  ));
create policy read_wich on public.wich_horoscopes for select
  using (date <= (now() at time zone 'Asia/Tokyo')::date and (
    exists (select 1 from public.horoscope_sources where source='wich' and enabled)
    or exists (select 1 from public.daily_horoscope_sources d
               where d.date=wich_horoscopes.date and d.source='wich')
  ));
create policy read_daily_source on public.daily_horoscope_sources for select using (date <= (now() at time zone 'Asia/Tokyo')::date);

create view public.resolved_horoscopes_v2 with (security_invoker = true) as
with candidates as (
  select h.date, h.zodiac_sign::text, h.zodiac_name, h.rank, h.advice, h.advice_ko,
    h.source::text, h.lucky_place, h.lucky_place_ko,
    h.lucky_item_ohaasa, h.lucky_item_ohaasa_ko,
    h.lucky_color, h.lucky_color_ko, h.lucky_item, h.lucky_item_ko,
    h.money_score, h.love_score, h.work_score, h.health_score,
    null::jsonb as mezamashi
  from public.horoscopes h
  where (h.date < date '2026-10-26' and h.source in ('ohaasa', 'gogo'))
     or (extract(isodow from h.date) between 1 and 5 and h.source = 'ohaasa')
     or (extract(isodow from h.date) in (6, 7) and h.source = 'gogo')
  union all
  select m.date, m.zodiac_sign, m.zodiac_name, m.rank, m.advice, m.advice_ko,
    'mezamashi'::text, null, null, null, null,
    null, null, null, null, null, null, null, null, to_jsonb(m)
  from public.mezamashi_horoscopes m
  where ((m.date < date '2026-12-19' and extract(isodow from m.date) in (6, 7))
      or (m.date >= date '2026-12-19' and extract(isodow from m.date) <> 7))
    and nullif(btrim(m.lucky_point), '') is not null
    and nullif(btrim(m.lucky_color), '') is not null
  union all
  select t.date, t.zodiac_sign, t.zodiac_name, t.rank, t.advice, t.advice_ko,
    'wich'::text, null, null, null, null,
    t.lucky_color, t.lucky_color_ko, t.lucky_item, t.lucky_item_ko,
    t.money_score, t.love_score, t.work_score, null, null::jsonb
  from public.wich_horoscopes t
  where exists (select 1 from public.horoscope_sources where source='wich' and enabled)
     or exists (select 1 from public.daily_horoscope_sources d
                where d.date=t.date and d.source='wich')
), complete as (
  select date, source
  from candidates
  where date <= (now() at time zone 'Asia/Tokyo')::date
  group by date, source
  having count(*) = 12 and count(distinct zodiac_sign) = 12
    and count(distinct rank) = 12
    and bool_and(rank between 1 and 12 and coalesce(advice ~ '[^[:space:]]',false)
      and (date < date '2026-12-19' or coalesce(advice_ko ~ '[가-힣]',false))
      and zodiac_sign in ('aries','taurus','gemini','cancer','leo','virgo',
        'libra','scorpio','sagittarius','capricorn','aquarius','pisces'))
), selected as (
  select distinct on (c.date) c.date, c.source
  from complete c left join public.daily_horoscope_sources d using (date)
  where d.source is null or c.source = d.source
  order by c.date, case c.source when 'wich' then 2 when 'mezamashi' then 1 else 0 end
)
select c.*, d.date is not null as source_pinned,
  to_jsonb(cfg) - 'source' - 'sort_order' - 'show_in_picker' - 'enabled' as source_config
from candidates c join selected s using (date, source)
left join public.daily_horoscope_sources d on d.date=c.date
left join public.horoscope_sources cfg on cfg.source=c.source;
comment on view public.resolved_horoscopes_v2 is 'First ready broadcast by priority, pinned on first live notification batch.';

-- The picker reads the independent Gogo collector, even on weekdays.
create view public.broadcast_horoscopes_v2 with (security_invoker = true) as
with broadcasts as (
  select h.date, h.zodiac_sign::text, h.zodiac_name, h.rank, h.advice, h.advice_ko,
    h.source::text, h.lucky_place, h.lucky_place_ko,
    h.lucky_item_ohaasa, h.lucky_item_ohaasa_ko,
    h.lucky_color, h.lucky_color_ko, h.lucky_item, h.lucky_item_ko,
    h.money_score, h.love_score, h.work_score, h.health_score,
    null::jsonb as mezamashi
  from public.horoscopes h
  where h.source = 'ohaasa'
  union all
  select m.date, m.zodiac_sign, m.zodiac_name, m.rank, m.advice, m.advice_ko,
    'mezamashi'::text, null, null, null, null,
    null, null, null, null, null, null, null, null, to_jsonb(m)
  from public.mezamashi_horoscopes m
  union all
  select t.date, t.zodiac_sign, t.zodiac_name, t.rank, t.advice, t.advice_ko,
    'wich'::text, null, null, null, null,
    t.lucky_color, t.lucky_color_ko, t.lucky_item, t.lucky_item_ko,
    t.money_score, t.love_score, t.work_score, null, null::jsonb
  from public.wich_horoscopes t
  union all
  select g.date,g.zodiac_sign,g.zodiac_name,g.rank,g.advice,g.advice_ko,
    'gogo',null,null,null,null,g.lucky_color,g.lucky_color_ko,g.lucky_item,g.lucky_item_ko,
    g.money_score,g.love_score,g.work_score,g.health_score,null::jsonb
  from public.gogo_horoscopes g
)
select b.*, to_jsonb(cfg) - 'source' - 'sort_order' - 'show_in_picker' - 'enabled' as source_config
from broadcasts b join public.horoscope_sources cfg using (source)
where cfg.enabled and cfg.show_in_picker and b.date <= (now() at time zone 'Asia/Tokyo')::date;

revoke all on public.resolved_horoscopes_v2, public.broadcast_horoscopes_v2 from public, anon, authenticated, service_role;
grant select on public.resolved_horoscopes_v2, public.broadcast_horoscopes_v2 to anon, authenticated, service_role;

-- Serialize first dispatch and changes to existing candidates for the same day.
-- A pinned batch already has all 12 PKs. ON CONFLICT UPDATE also fires this guard.
create function public.protect_pinned_horoscope() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare
  old_source text;
begin
  if tg_table_name = 'horoscopes' then
    old_source := old.source::text;
  else
    old_source := tg_argv[0];
  end if;
  perform pg_catalog.pg_advisory_xact_lock(20261219, old.date - date '2000-01-01');
  if exists (select 1 from public.daily_horoscope_sources
             where date = old.date and source = old_source) then
    return null;
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;
revoke all on function public.protect_pinned_horoscope() from public, anon, authenticated;
create trigger protect_pinned before update or delete on public.horoscopes
  for each row execute function public.protect_pinned_horoscope();
create trigger protect_pinned before update or delete on public.mezamashi_horoscopes
  for each row execute function public.protect_pinned_horoscope('mezamashi');
create trigger protect_pinned before update or delete on public.wich_horoscopes
  for each row execute function public.protect_pinned_horoscope('wich');

create function public.pin_daily_horoscope(p_date date)
returns setof public.resolved_horoscopes_v2
language plpgsql volatile security invoker set search_path = '' as $$
begin
  perform pg_catalog.pg_advisory_xact_lock(20261219, p_date - date '2000-01-01');
  insert into public.daily_horoscope_sources(date,source)
    select date,source from public.resolved_horoscopes_v2
    where date=p_date and nullif(btrim(advice_ko),'') is not null
    group by date,source having count(*)=12
    on conflict (date) do nothing;
  -- A concurrent crawl may have supplied the first rows after an empty INSERT.
  return query select * from public.resolved_horoscopes_v2 where date=p_date and source_pinned;
end;
$$;
revoke all on function public.pin_daily_horoscope(date) from public, anon, authenticated;
grant execute on function public.pin_daily_horoscope(date) to service_role;
commit;
