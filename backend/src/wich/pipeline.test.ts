import type { SupabaseClient } from "@supabase/supabase-js";
import { it, expect, vi, afterEach } from "vitest";
import { collectWich, parseWich } from "./pipeline";
import {
  translateAdvice,
  translateHoroscopePhrase,
} from "../translator/translate";
vi.mock("../translator/translate", () => ({
  translateAdvice: vi.fn(),
  translateHoroscopePhrase: vi.fn(),
  containsJapanese: () => false,
}));
const date = "2026-12-20";
const names =
  "やぎ おとめ おうし みずがめ かに さそり うお おひつじ しし いて ふたご てんびん".split(
    " ",
  );
const html =
  '<p class="unsei-date">2026年12月20日（日）</p>' +
  names
    .map(
      (n, i) => `
<section><span class="rank-name">${n}座</span><span class="rank-no">${i + 1}位</span>
<p class="rank-text">本文${i}</p>
<dl class="rank-cats">${["恋愛運", "仕事運", "金運"].map((label, j) => `<dt>${label}<span class="stars" aria-label="5段階中${3 + j}">${'<span class="on">★</span>'.repeat(3 + j)}${'<span class="off">★</span>'.repeat(2 - j)}</span></dt>`).join("")}</dl>
<ul class="rank-lucky"><li><span>ラッキーカラー</span>白</li><li><span>ラッキーアイテム</span>本</li><li><span>開運アクション</span>不要</li></ul></section>`,
    )
    .join("");
afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});
it("uses filled stars, checks date and rejects incomplete rankings", () => {
  const rows = parseWich(html, date)!;
  expect(rows).toHaveLength(12);
  expect(rows[0]).toMatchObject({
    zodiac_sign: "capricorn",
    rank: 1,
    lucky_color: "白",
    lucky_item: "本",
    love_score: 3,
    work_score: 4,
    money_score: 5,
  });
  expect(JSON.stringify(rows)).not.toContain("不要");
  expect(parseWich(html, "2026-12-21")).toBeNull();
  for (const bad of [
    "12位",
    "やぎ座",
    "本文11",
    "5段階中3",
    "ラッキーアイテム",
    "白",
  ])
    expect(() => parseWich(html.replace(bad, ""), date)).toThrow();
  expect(() => parseWich(html.replace("やぎ座", "うお座"), date)).toThrow();
});
it.each(["cached", "stale", "dry_run", "saved", "partial"])(
  "checks both dates, atomic writes: %s",
  async (mode) => {
    const upsert = vi.fn(async () => ({ error: null }));
    const db = {
      from: () => ({
        select: () => ({
          eq: async (column: string) =>
            column === "source"
              ? { data: [{ enabled: true }] }
              : {
                  data:
                    mode === "cached"
                      ? names.map(() => ({
                          advice_ko: "번역",
                          lucky_color_ko: "흰색",
                          lucky_item_ko: "책",
                        }))
                      : [],
                },
        }),
        upsert,
      }),
    };
    const stale = html.replace("20日", "19日");
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response(stale))
      .mockResolvedValueOnce(new Response(mode === "stale" ? stale : html));
    vi.stubGlobal("fetch", fetch);
    vi.mocked(translateAdvice).mockImplementation(async (text) =>
      mode === "partial" && text === "本文11" ? null : "번역",
    );
    vi.mocked(translateHoroscopePhrase).mockResolvedValue("번역");
    const task = collectWich(
      db as unknown as SupabaseClient,
      date,
      mode === "dry_run",
    );
    if (mode === "partial") await expect(task).rejects.toThrow("translation");
    else expect(await task).toBe(mode);
    expect(fetch).toHaveBeenCalledTimes(mode === "cached" ? 0 : 2);
    if (mode === "saved") {
      expect(upsert).toHaveBeenCalledOnce();
      expect(translateHoroscopePhrase).toHaveBeenCalledTimes(2);
      expect(upsert).toHaveBeenCalledWith(
        expect.arrayContaining([
          expect.objectContaining({
            rank: 12,
            lucky_color_ko: "번역",
            lucky_item_ko: "번역",
          }),
        ]),
        { onConflict: "date,zodiac_sign" },
      );
    } else expect(upsert).not.toHaveBeenCalled();
  },
);

it("does not fetch or translate WICH while disabled", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const db = {
    from: () => ({
      select: () => ({ eq: async () => ({ data: [{ enabled: false }] }) }),
    }),
  } as unknown as SupabaseClient;
  for (const dry of [false, true])
    expect(await collectWich(db, date, dry)).toBe("disabled");
  expect(fetch).not.toHaveBeenCalled();
  expect(translateAdvice).not.toHaveBeenCalled();
  expect(translateHoroscopePhrase).not.toHaveBeenCalled();
});
