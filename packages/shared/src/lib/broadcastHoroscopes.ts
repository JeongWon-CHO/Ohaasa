import type { SupabaseClient } from "@supabase/supabase-js";
import { ZODIAC_MAP } from "../constants/zodiac";
import type { Horoscope, HoroscopeSource } from "../types/horoscope";

export function isBroadcastSource(value: unknown): value is HoroscopeSource {
  return typeof value === "string" && /^[a-z][a-z0-9_-]{0,63}$/.test(value);
}

export function completeBroadcast(rows: Horoscope[]): boolean {
  return (
    Array.isArray(rows) &&
    rows.length === 12 &&
    rows.every(
      (row) =>
        row &&
        /^\d{4}-\d{2}-\d{2}$/.test(row.date) &&
        row.date === rows[0].date &&
        row.source === rows[0].source &&
        isBroadcastSource(row.source) &&
        (row.date < "2026-12-19" ||
          (typeof row.advice_ko === "string" &&
            /[가-힣]/.test(row.advice_ko))) &&
        Object.hasOwn(ZODIAC_MAP, row.zodiac_sign) &&
        typeof row.advice === "string" &&
        row.advice.trim() &&
        Number.isInteger(row.rank) &&
        row.rank >= 1 &&
        row.rank <= 12,
    ) &&
    new Set(rows.map((row) => row.rank)).size === 12 &&
    new Set(rows.map((row) => row.zodiac_sign)).size === 12
  );
}

/** 소스를 섞거나 불완전한 날짜를 공개하지 않는다. */
export function latestCompleteBroadcast(
  rows: Horoscope[],
  source: HoroscopeSource,
): Horoscope[] {
  const dates = [...new Set(rows.map((row) => row.date))].sort().reverse();
  for (const date of dates) {
    const group = rows.filter(
      (row) => row.date === date && row.source === source,
    );
    if (
      completeBroadcast(group) &&
      group.every(
        (row) =>
          (row.source_config?.display_type ?? source) !== "mezamashi" ||
          Boolean(
            row.mezamashi?.lucky_point?.trim() &&
            row.mezamashi?.lucky_color?.trim(),
          ),
      )
    )
      return group.sort((a, b) => a.rank - b.rank);
  }
  return [];
}

/** 방송별 뷰의 최신 저장 날짜들을 조회한다. 수집·번역·기기 등록은 실행하지 않는다. */
export async function fetchBroadcastHoroscopes(
  client: SupabaseClient,
  source: HoroscopeSource,
  signal: AbortSignal,
): Promise<Horoscope[]> {
  const today = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
  const { data, error } = await client
    .from("broadcast_horoscopes_v2")
    .select("*")
    .eq("source", source)
    .lte("date", today)
    .order("date", { ascending: false })
    .order("rank", { ascending: true })
    .limit(168)
    .abortSignal(signal);
  if (error) throw error;
  return latestCompleteBroadcast((data ?? []) as Horoscope[], source);
}
