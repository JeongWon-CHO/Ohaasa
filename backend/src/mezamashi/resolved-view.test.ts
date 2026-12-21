import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const signs = [
  "aries",
  "taurus",
  "gemini",
  "cancer",
  "leo",
  "virgo",
  "libra",
  "scorpio",
  "sagittarius",
  "capricorn",
  "aquarius",
  "pisces",
];
let db: PGlite;

async function insert(
  source: "ohaasa" | "gogo" | "mezamashi",
  date: string,
  count = 12,
) {
  const table = source === "mezamashi" ? "mezamashi_horoscopes" : "horoscopes";
  const rows = signs.slice(0, count).map((sign, i) => ({
    date,
    zodiac_sign: sign,
    zodiac_name: sign,
    rank: i + 1,
    advice: `${source} original`,
    advice_ko: `${source} 번역`,
    ...(source === "mezamashi"
      ? {
          lucky_point: "場所",
          lucky_color: "ブルー",
          lucky_point_ko: "장소",
          lucky_color_ko: "파란색",
        }
      : { source, love_score: 6 }),
  }));
  await db.query(
    `insert into public.${table} select * from jsonb_populate_recordset(null::public.${table}, $1::jsonb)`,
    [JSON.stringify(rows)],
  );
}

async function selected(date: string, v2 = false) {
  return (
    await db.query<{
      source: string;
      mezamashi: unknown;
      love_score: number | null;
    }>(
      `select source, mezamashi, love_score from public.resolved_horoscopes${v2 ? "_v2" : ""} where date=$1`,
      [date],
    )
  ).rows;
}

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create table public.horoscopes (
      date date not null, zodiac_sign text not null, zodiac_name text, rank integer,
      advice text, advice_ko text, source text, lucky_place text, lucky_place_ko text,
      lucky_item_ohaasa text, lucky_item_ohaasa_ko text, lucky_color text, lucky_color_ko text,
      lucky_item text, lucky_item_ko text, money_score integer, love_score integer,
      work_score integer, health_score integer, primary key(date, zodiac_sign)
    );
    alter table public.horoscopes enable row level security;
    grant select on public.horoscopes to anon, authenticated, service_role;
    create policy read_horoscopes on public.horoscopes for select using (true);
  `);
  for (const name of [
    "20261026000000_mezamashi_horoscopes.sql",
    "20261026010000_resolved_horoscopes.sql",
    "20261027000000_gogo_horoscopes.sql",
    "20261219000000_wich.sql",
    "20261221000000_legacy_wich.sql",
  ]) {
    await db.exec(
      readFileSync(
        resolve(__dirname, "../../../supabase/migrations", name),
        "utf8",
      ),
    );
  }
  expect(
    (
      await db.query(
        "select enabled from horoscope_sources where source='wich'",
      )
    ).rows,
  ).toEqual([{ enabled: false }]);
}, 30_000);
beforeEach(async () => {
  await db.exec(
    "reset role; update horoscope_sources set enabled=true where source='wich'; truncate public.horoscopes, public.mezamashi_horoscopes, public.gogo_horoscopes, public.wich_horoscopes, public.daily_horoscope_sources, public.legacy_wich_dates;",
  );
});
afterAll(async () => {
  await db.close();
});

describe("실제 PostgreSQL 조회 뷰: 날짜별 하나의 완전한 소스", () => {
  it("새 고고 테이블의 데이터는 기존 운세 선택에 개입하지 않고 익명 읽기만 허용한다", async () => {
    await insert("ohaasa", "2026-10-26");
    const before = await selected("2026-10-26");
    await db.exec(`insert into public.gogo_horoscopes
      (date,zodiac_sign,zodiac_name,rank,advice,lucky_color,lucky_item,money_score,love_score,work_score,health_score)
      values ('2026-10-26','aries','おひつじ座',1,'本文','青','本',3,3,3,3);
      set role anon;`);
    expect(
      (await db.query("select * from public.gogo_horoscopes")).rows,
    ).toHaveLength(1);
    expect(await selected("2026-10-26")).toEqual(before);
    await expect(
      db.exec("delete from public.gogo_horoscopes"),
    ).rejects.toThrow();
    await db.exec("reset role; truncate public.gogo_horoscopes;");
  });
  it("새 고고 테이블은 service_role 저장과 PK 재실행을 허용하고 잘못된 점수는 거부한다", async () => {
    await db.exec(`set role service_role;
      insert into public.gogo_horoscopes
      (date,zodiac_sign,zodiac_name,rank,advice,lucky_color,lucky_item,money_score,love_score,work_score,health_score)
      values ('2026-10-27','aries','おひつじ座',1,'本文','青','本',3,3,3,3);
      insert into public.gogo_horoscopes select * from public.gogo_horoscopes
      on conflict (date,zodiac_sign) do update set advice_ko='번역';`);
    const result = await db.query<{ advice_ko: string }>(
      "select advice_ko from public.gogo_horoscopes",
    );
    expect(result.rows).toEqual([{ advice_ko: "번역" }]);
    await expect(
      db.exec("update public.gogo_horoscopes set money_score=7"),
    ).rejects.toThrow();
    await expect(
      db.exec("update public.gogo_horoscopes set zodiac_sign='unknown'"),
    ).rejects.toThrow();
    await expect(
      db.exec("update public.gogo_horoscopes set rank=13"),
    ).rejects.toThrow();
    await db.exec("reset role;");
  });
  it("평일에는 오하아사만 선택한다", async () => {
    await insert("ohaasa", "2026-10-23");
    await insert("mezamashi", "2026-10-23");
    expect((await selected("2026-10-23")).map((r) => r.source)).toEqual(
      Array(12).fill("ohaasa"),
    );
  });
  it("평일 오하아사가 없으면 메자마시로 바꾸지 않는다", async () => {
    await insert("mezamashi", "2026-10-23");
    expect(await selected("2026-10-23")).toHaveLength(0);
  });
  it("새 규칙 이전의 평일 고고 운세 이력도 유지한다", async () => {
    await insert("gogo", "2026-05-18");
    expect(await selected("2026-05-18")).toHaveLength(12);
    expect((await selected("2026-05-18"))[0].source).toBe("gogo");
  });
  it("새 규칙부터 평일에는 고고·메자마시를 자동 대체하지 않는다", async () => {
    await insert("gogo", "2026-10-26");
    await insert("mezamashi", "2026-10-26");
    expect(await selected("2026-10-26")).toHaveLength(0);
  });
  it("주말에는 완전한 고고를 우선한다", async () => {
    await insert("gogo", "2026-10-24");
    await insert("mezamashi", "2026-10-24");
    expect(
      (await selected("2026-10-24")).every((r) => r.source === "gogo"),
    ).toBe(true);
    expect(await selected("2026-10-24")).toHaveLength(12);
  });
  it("고고가 불완전하면 메자마시 12개를 섞지 않고 선택한다", async () => {
    await insert("gogo", "2026-10-24", 11);
    await insert("mezamashi", "2026-10-24");
    const rows = await selected("2026-10-24");
    expect(rows).toHaveLength(12);
    expect(
      rows.every(
        (r) => r.source === "mezamashi" && r.mezamashi && r.love_score === null,
      ),
    ).toBe(true);
  });
  it("고고 순위가 중복되거나 본문이 비어도 메자마시로 대체한다", async () => {
    await insert("gogo", "2026-10-24");
    await insert("mezamashi", "2026-10-24");
    await db.exec(
      "update public.horoscopes set rank=1 where zodiac_sign='taurus';",
    );
    expect((await selected("2026-10-24"))[0].source).toBe("mezamashi");
    await db.exec(
      "update public.horoscopes set rank=2, advice='' where zodiac_sign='taurus';",
    );
    expect((await selected("2026-10-24"))[0].source).toBe("mezamashi");
  });
  it("둘 다 없으면 오늘을 비워 최근의 완전한 날짜를 조회할 수 있다", async () => {
    await insert("gogo", "2026-10-24");
    expect(await selected("2026-10-25")).toHaveLength(0);
    const latest = await db.query<{ date: string }>(
      "select date::text from public.resolved_horoscopes order by date desc limit 1",
    );
    expect(latest.rows[0].date).toBe("2026-10-24");
  });
  it("메자마시도 누락되면 공개하지 않는다", async () => {
    await insert("mezamashi", "2026-10-24", 11);
    expect(await selected("2026-10-24")).toHaveLength(0);
  });
  it("본문 번역이 누락되면 알림 준비가 완료되지 않는다", async () => {
    await insert("mezamashi", "2026-10-24");
    await db.exec(
      "update public.mezamashi_horoscopes set advice_ko=null where zodiac_sign='aries';",
    );
    const result = await db.query<{ ready: boolean }>(
      "select bool_and(nullif(advice_ko, '') is not null) as ready from public.resolved_horoscopes",
    );
    expect(result.rows[0].ready).toBe(false);
  });
  it("익명 사용자는 조회만 가능하고 원본 RLS도 유지된다", async () => {
    await insert("gogo", "2026-10-24");
    await db.exec("set role anon;");
    expect(await selected("2026-10-24")).toHaveLength(12);
    await expect(
      db.exec("delete from public.resolved_horoscopes;"),
    ).rejects.toThrow();
    await db.exec(
      "reset role; drop policy read_horoscopes on public.horoscopes; set role anon;",
    );
    expect(await selected("2026-10-24")).toHaveLength(0);
    await db.exec(
      "reset role; create policy read_horoscopes on public.horoscopes for select using (true);",
    );
  });
});

it("locks the first ready source across slots, never on incomplete data", async () => {
  const day = "2026-12-19";
  const pin = () =>
    db.query("select * from public.pin_daily_horoscope($1)", [day]);
  await insertWich(day);
  await expect(
    db.exec("update public.wich_horoscopes set love_score=6"),
  ).rejects.toThrow();
  await insert("gogo", day, 11);
  await db.exec("set role anon");
  expect((await selected(day, true))[0]).toMatchObject({
    source: "wich",
    love_score: 3,
  });
  expect(await selected(day)).toHaveLength(0);
  expect(
    (await db.query("select source_config from public.broadcast_horoscopes_v2"))
      .rows[0],
  ).toMatchObject({ source_config: { source_label: "WICH", score_max: 5 } });
  await expect(
    db.exec("insert into public.legacy_wich_dates values ('2026-12-19')"),
  ).rejects.toThrow();
  await expect(pin()).rejects.toThrow();
  await db.exec("reset role; set role service_role");
  expect((await pin()).rows).toHaveLength(12);
  await db.exec("insert into public.legacy_wich_dates values ('2026-12-19')");
  expect(await selected(day)).toHaveLength(12);
  await db.exec(
    "update public.wich_horoscopes set advice_ko='변경' where rank=1",
  );
  await db.exec("reset role; delete from public.horoscopes");
  await insert("gogo", day);
  expect((await selected(day, true))[0]).toMatchObject({
    source: "wich",
    love_score: 3,
  });
  await db.exec("set role anon");
  expect(
    (
      await db.query(
        "select source,advice_ko,love_score from public.resolved_horoscopes",
      )
    ).rows,
  ).toEqual(
    Array(12).fill({
      source: "gogo",
      advice_ko: "번역\n\n※ 오늘은 임시로 WICH 운세가 제공됩니다.",
      love_score: 3,
    }),
  );
  await db.exec("reset role");
  expect((await pin()).rows[0]).toMatchObject({ source: "wich" });
});

it("skips incomplete translations and excludes Sunday Mezamashi", async () => {
  await insert("mezamashi", "2026-12-19");
  await insert("gogo", "2026-12-19");
  await db.exec("update public.horoscopes set advice_ko=null where rank=1");
  expect((await selected("2026-12-19", true))[0].source).toBe("mezamashi");
  await db.exec("update public.horoscopes set advice_ko='本文' where rank=1");
  expect((await selected("2026-12-19", true))[0].source).toBe("mezamashi");
  await insert("mezamashi", "2026-12-20");
  expect(await selected("2026-12-20", true)).toHaveLength(0);
});

it("V2 평일에는 메자마시 대체 후 오하아사 우선, V1은 기존 정책 유지", async () => {
  const day = "2026-12-21";
  await insert("mezamashi", day);
  expect(await selected(day)).toHaveLength(0);
  expect((await selected(day, true))[0].source).toBe("mezamashi");
  await insert("ohaasa", day);
  expect((await selected(day, true))[0].source).toBe("ohaasa");
});

it("hides tomorrow's scheduled WICH from public views, even with a legacy registration", async () => {
  await insertWich("2099-12-27");
  await db.exec(`insert into public.legacy_wich_dates values ('2099-12-27');
    set role anon`);
  for (const view of [
    "wich_horoscopes",
    "resolved_horoscopes",
    "resolved_horoscopes_v2",
    "broadcast_horoscopes_v2",
    "legacy_wich_dates",
  ])
    expect(
      (await db.query("select date from public." + view)).rows,
    ).toHaveLength(0);
  await expect(
    db.exec("update public.horoscope_sources set score_max=3"),
  ).rejects.toThrow();
});

it.each(["ohaasa", "gogo", "mezamashi", "wich"] as const)(
  "preserves pinned %s rows across recollection and deletion",
  async (source) => {
    const day = source === "ohaasa" ? "2026-12-21" : "2026-12-19";
    const table =
      source === "wich" || source === "mezamashi"
        ? source + "_horoscopes"
        : "horoscopes";
    if (source === "wich") await insertWich(day);
    else await insert(source, day);
    await db.exec(`update ${table} set advice_ko='확정 전' where rank=1`);
    const pin = () =>
      db.query(
        "select source,advice_ko from pin_daily_horoscope($1) order by rank",
        [day],
      );
    const first = (await pin()).rows;
    expect(first).toHaveLength(12);
    expect(first[0]).toMatchObject({ source, advice_ko: "확정 전" });
    await db.exec(`insert into ${table} select * from ${table}
      on conflict(date,zodiac_sign) do update set advice_ko='변경됨';
      delete from ${table} where rank=2`);
    if (source !== "wich")
      await db.exec(`update ${table} set advice_ko=null where rank=1`);
    expect((await pin()).rows).toEqual(first);
    expect(await selected(day, true)).toHaveLength(12);
  },
);

async function insertWich(day: string) {
  await db.query(
    `insert into public.wich_horoscopes(date,zodiac_sign,zodiac_name,rank,advice,advice_ko,lucky_color,lucky_color_ko,lucky_item,lucky_item_ko,love_score,work_score,money_score)
    select $1::date,sign,sign,i,'original','번역','白','흰색','本','책',3,4,5
    from unnest($2::text[]) with ordinality as a(sign,i)`,
    [day, signs],
  );
}

const activate = (date: string) =>
  db.query("select public.activate_legacy_wich($1) as result", [date]);
async function kstDay(offset = 0) {
  return (
    await db.query<{ day: string }>(
      "select ((now() at time zone 'Asia/Seoul')::date + $1::int)::text as day",
      [offset],
    )
  ).rows[0].day;
}

it("activates once, verifies both views, and never pins or exposes tomorrow", async () => {
  const today = await kstDay(),
    tomorrow = await kstDay(1);
  await insertWich(today);
  await insertWich(tomorrow);
  await db.exec("set role anon");
  await expect(activate(today)).rejects.toThrow();
  await db.exec("reset role; set role service_role");
  await expect(activate(await kstDay(-1))).rejects.toThrow();
  for (const day of [today, today, tomorrow]) {
    expect((await activate(day)).rows[0]).toMatchObject({
      result: { result: day === today ? "verified" : "scheduled", count: 12 },
    });
  }
  expect((await db.query("select * from legacy_wich_dates")).rows).toHaveLength(
    2,
  );
  expect(
    (await db.query("select * from daily_horoscope_sources")).rows,
  ).toHaveLength(0);
  expect(await selected(tomorrow)).toHaveLength(0);
});
it("rolls back only a new registration if V1 verification fails", async () => {
  const today = await kstDay();
  await insertWich(today);
  await db.exec(
    "alter view resolved_horoscopes rename to original_v1; create view resolved_horoscopes as select * from original_v1 where rank < 12",
  );
  try {
    await expect(activate(today)).rejects.toThrow(/verification/);
    expect(
      (await db.query("select * from legacy_wich_dates")).rows,
    ).toHaveLength(0);
    await db.query("insert into legacy_wich_dates(date) values ($1)", [today]);
    await expect(activate(today)).rejects.toThrow(/verification/);
    expect(
      (await db.query("select * from legacy_wich_dates")).rows,
    ).toHaveLength(1);
  } finally {
    await db.exec(
      "drop view resolved_horoscopes; alter view original_v1 rename to resolved_horoscopes",
    );
  }
});
it("does not activate incomplete WICH or replace a normal selection", async () => {
  const day = await kstDay();
  await expect(activate(day)).rejects.toThrow(/incomplete/);
  await insertWich(day);
  await insert(
    [0, 6].includes(new Date(day).getUTCDay()) ? "gogo" : "ohaasa",
    day,
  );
  expect((await activate(day)).rows[0]).toMatchObject({
    result: { result: "normal source available" },
  });
  expect((await db.query("select * from legacy_wich_dates")).rows).toHaveLength(
    0,
  );
});

it("does not return an unpinned source arriving between the insert and re-read", async () => {
  // Force the same visibility change as a concurrent commit between RPC statements.
  await db.exec(`create function late_rows() returns trigger language plpgsql as $$
    begin
      insert into public.horoscopes(date,source,zodiac_sign,zodiac_name,rank,advice,advice_ko)
      select '2026-12-21','ohaasa',sign,sign,i,'text','번역'
      from unnest(array['${signs.join("','")}']) with ordinality as a(sign,i)
      on conflict do nothing;
      return null;
    end; $$;
    create trigger late_rows after insert on daily_horoscope_sources
    for each statement execute function late_rows();`);
  try {
    const pin = () =>
      db.query("select source_pinned from pin_daily_horoscope('2026-12-21')");
    expect((await pin()).rows).toHaveLength(0);
    expect((await pin()).rows).toEqual(Array(12).fill({ source_pinned: true }));
  } finally {
    await db.exec(
      "drop trigger late_rows on daily_horoscope_sources; drop function late_rows()",
    );
  }
});

it("hides disabled WICH from the picker, resolution and manual activation", async () => {
  const day = await kstDay();
  await insertWich(day);
  await db.exec(
    "update horoscope_sources set enabled=false where source='wich'; set role anon",
  );
  expect(await selected(day, true)).toHaveLength(0);
  expect(
    (await db.query("select * from horoscope_sources where source='wich'"))
      .rows,
  ).toHaveLength(0);
  expect(
    (await db.query("select * from broadcast_horoscopes_v2")).rows,
  ).toHaveLength(0);
  await db.exec("reset role;set role service_role");
  expect(
    (await db.query("select * from pin_daily_horoscope($1)", [day])).rows,
  ).toHaveLength(0);
  await expect(activate(day)).rejects.toThrow(/disabled/);
});

it.each(["mezamashi", "wich"] as const)("keeps unregistered weekday V1 independent of a %s push", async source => {
  const day = "2026-12-21";
  if (source === "wich") await insertWich(day);
  else await insert(source, day);
  await db.exec("set role service_role");
  const push = await db.query("select source from pin_daily_horoscope($1)", [day]);
  expect(push.rows).toEqual(Array(12).fill({ source }));
  await db.exec("set role anon");
  expect(await selected(day)).toHaveLength(0);
  expect(await selected(day, true)).toHaveLength(12);
});

it("keeps only pinned WICH visible and identical for later batches after disabling", async () => {
  const day = "2026-12-20";
  await insertWich(day);
  await insertWich("2026-12-19");
  await db.query("insert into legacy_wich_dates(date) values ($1)", [day]);
  const pin = () => db.query("select * from pin_daily_horoscope($1) order by rank", [day]);
  await db.exec("set role service_role");
  const first = await pin();
  expect(first.rows).toHaveLength(12);
  await db.exec("reset role; update horoscope_sources set enabled=false where source='wich'; set role anon");
  expect(await selected(day)).toHaveLength(12);
  expect((await db.query("select * from resolved_horoscopes_v2 order by rank")).rows).toEqual(first.rows);
  expect((await db.query("select * from wich_horoscopes")).rows).toHaveLength(12);
  expect((await db.query("select * from broadcast_horoscopes_v2")).rows).toHaveLength(0);
  await db.exec("reset role; set role service_role");
  expect((await pin()).rows).toEqual(first.rows);
});
