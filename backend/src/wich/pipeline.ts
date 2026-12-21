import * as cheerio from "cheerio";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  containsJapanese,
  translateAdvice,
  translateHoroscopePhrase,
} from "../translator/translate";

const origin = "https://wich.co.jp/uranai/unsei/";
const signs = new Map(
  Object.entries({
    おひつじ座: "aries",
    おうし座: "taurus",
    ふたご座: "gemini",
    かに座: "cancer",
    しし座: "leo",
    おとめ座: "virgo",
    てんびん座: "libra",
    さそり座: "scorpio",
    いて座: "sagittarius",
    やぎ座: "capricorn",
    みずがめ座: "aquarius",
    うお座: "pisces",
  }),
);

function target(text: string) {
  const m = text.trim().match(/^(\d{4})年(\d{1,2})月(\d{1,2})日/);
  return m && [m[1], m[2].padStart(2, "0"), m[3].padStart(2, "0")].join("-");
}

export function parseWich(html: string, date: string) {
  const $ = cheerio.load(html);
  const day = target($(".unsei-date").first().text());
  if (!day) throw Error("[wich] missing date");
  if (day !== date) return null;
  const rows = $(".rank-cats")
    .toArray()
    .map((el, i) => {
      const card = $(el).parent();
      const zodiac_name = card.find(".rank-name").text().trim();
      const zodiac_sign = signs.get(zodiac_name);
      const rank = i + 1;
      const advice = card.find(".rank-text").text().trim();
      if (
        !zodiac_sign ||
        !advice ||
        card.find(".rank-no").text().trim() !== rank + "位"
      )
        throw Error("[wich] invalid ranking");
      function score(label: string) {
        const stars = $(el)
          .find("dt")
          .filter((_, dt) => $(dt).text().trim().startsWith(label))
          .find(".stars");
        const value = stars.find(".on").length;
        if (
          stars.length !== 1 ||
          value < 1 ||
          value > 5 ||
          stars.attr("aria-label") !== "5段階中" + value
        )
          throw Error("[wich] invalid score");
        return value;
      }
      function lucky(label: string) {
        const node = card
          .find(".rank-lucky li")
          .filter(
            (_, li) => $(li).find("span").first().text().trim() === label,
          );
        const value = node.text().replace(label, "").trim();
        if (node.length !== 1 || !value)
          throw Error("[wich] missing lucky field");
        return value;
      }
      return {
        date,
        zodiac_name,
        zodiac_sign,
        rank,
        advice,
        love_score: score("恋愛運"),
        work_score: score("仕事運"),
        money_score: score("金運"),
        lucky_color: lucky("ラッキーカラー"),
        lucky_item: lucky("ラッキーアイテム"),
      };
    });
  if (rows.length !== 12 || new Set(rows.map((r) => r.zodiac_sign)).size !== 12)
    throw Error("[wich] incomplete ranking");
  return rows;
}

// Around midnight the two rolling pages can lag by a day.
export async function fetchWich(date: string) {
  let failure: unknown;
  for (const path of ["today/", "tomorrow/"]) {
    try {
      const rows = parseWich(await read(origin + path), date);
      if (rows) return rows;
    } catch (error) {
      failure = error;
    }
  }
  if (failure) throw failure;
  return null;
}

function korean(value: string | null) {
  const text = value?.trim();
  if (!text || !/[가-힣]/.test(text) || containsJapanese(text))
    throw Error("[wich] incomplete translation");
  return text;
}

async function read(url: string) {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(15000),
    redirect: "error",
  });
  if (!res.ok) throw Error("[wich] HTTP " + res.status);
  return res.text();
}

export async function storedWich(db: SupabaseClient, date: string) {
  const { data, error } = await db
    .from("wich_horoscopes")
    .select("zodiac_sign,rank,advice_ko,lucky_color_ko,lucky_item_ko")
    .eq("date", date);
  if (error) throw Error("[wich] existing rows query failed");
  if (data.length !== 12) return null;
  // DB constraints guarantee the zodiac set and rank uniqueness.
  for (const row of data) {
    korean(row.advice_ko);
    korean(row.lucky_color_ko);
    korean(row.lucky_item_ko);
  }
  return data;
}

export async function wichEnabled(db: SupabaseClient) {
  const { data, error } = await db
    .from("horoscope_sources")
    .select("enabled")
    .eq("source", "wich");
  if (error) throw Error("[wich] source setting unavailable");
  return data?.[0]?.enabled === true;
}

export async function collectWich(
  db: SupabaseClient,
  date: string,
  dryRun: boolean,
) {
  if (!(await wichEnabled(db))) return "disabled";
  if (!dryRun && (await storedWich(db, date))) return "cached";
  const rows = await fetchWich(date);
  if (!rows) return "stale";
  if (dryRun) return "dry_run";
  const phrases = new Map<string, string>();
  async function phrase(text: string, kind: "color" | "point") {
    const key = kind + ":" + text;
    const cached = phrases.get(key);
    if (cached) return cached;
    const result = korean(await translateHoroscopePhrase(text, kind));
    phrases.set(key, result);
    return result;
  }
  const translated = [];
  for (const row of rows) {
    const advice_ko = korean(await translateAdvice(row.advice, "wich"));
    const lucky_color_ko = await phrase(row.lucky_color, "color");
    const lucky_item_ko = await phrase(row.lucky_item, "point");
    translated.push({ ...row, advice_ko, lucky_color_ko, lucky_item_ko });
  }
  const { error } = await db
    .from("wich_horoscopes")
    .upsert(translated, { onConflict: "date,zodiac_sign" });
  if (error) throw Error("[wich] save failed");
  return "saved";
}
