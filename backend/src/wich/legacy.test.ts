import { expect, it, vi, beforeEach } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { legacy, options } from "./legacy";
import { collectWich, storedWich } from "./pipeline";

vi.mock("./pipeline", () => ({ collectWich: vi.fn(), storedWich: vi.fn() }));
const now = Date.parse("2026-12-26T23:55:00+09:00");
const date = "2026-12-26";
const opts = options(["--date", date], now);
const rows = Array.from({ length: 12 }, (_, i) => ({
  source: "wich",
  zodiac_sign: String(i),
  rank: i + 1,
  advice_ko: "번역",
  lucky_color_ko: "색",
  lucky_item_ko: "책",
}));
function mockDb(current = rows) {
  const dates: object[] = [];
  const upsert = vi.fn(async (entry: object) => {
    dates.push(entry);
    return { error: null };
  });
  const tables: Record<string, object[]> = {
    legacy_wich_dates: dates,
    daily_horoscope_sources: [],
    horoscopes: [],
    resolved_horoscopes_v2: current,
    resolved_horoscopes: current.map((r) => ({
      ...r,
      source: "gogo",
      advice_ko: r.advice_ko + "\n\n※ 오늘은 임시로 WICH 운세가 제공됩니다.",
    })),
  };
  const db = {
    from: (table: string) => ({
      select: () => ({ eq: async () => ({ data: tables[table] }) }),
      upsert,
    }),
  } as unknown as SupabaseClient;
  return { db, upsert, tables };
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(storedWich).mockResolvedValue(rows);
});
it("only accepts today/tomorrow in KST and rejects mistyped flags", () => {
  for (const args of [
    ["--date", "2026-12-20"],
    ["--date", date, "--dryrun"],
    ["--date", "2026-12-28"],
    [],
  ])
    expect(() => options(args, now)).toThrow();
});
it("verifies identical rows and activates exactly once", async () => {
  const { db, upsert, tables } = mockDb();
  expect(await legacy(db, opts)).toMatchObject({
    result: "verified",
    count: 12,
  });
  await legacy(db, opts);
  expect(upsert).toHaveBeenCalledOnce();
  expect(collectWich).not.toHaveBeenCalled();
  tables.resolved_horoscopes.pop();
  await expect(legacy(db, opts)).rejects.toThrow("verification");
});
it("schedules without exposing tomorrow's rows", async () => {
  const { db, upsert } = mockDb([]);
  const tomorrow = options(["--date", "2026-12-27"], now);
  vi.mocked(storedWich).mockResolvedValueOnce(null);
  vi.mocked(collectWich).mockResolvedValueOnce("saved");
  expect(await legacy(db, tomorrow)).toMatchObject({ result: "scheduled" });
  expect(upsert).toHaveBeenCalledOnce();
});
it("does not write on dry runs, status checks or normal broadcasts", async () => {
  const { db, upsert, tables } = mockDb();
  vi.mocked(storedWich).mockResolvedValueOnce(null);
  vi.mocked(collectWich).mockResolvedValueOnce("dry_run");
  await legacy(db, { ...opts, dry: true });
  expect(collectWich).toHaveBeenCalledWith(db, date, true);
  await legacy(db, { ...opts, status: true });
  tables.resolved_horoscopes_v2 = [{ source: "gogo" }];
  await legacy(db, opts);
  expect(upsert).not.toHaveBeenCalled();
  expect(collectWich).toHaveBeenCalledOnce();
});
