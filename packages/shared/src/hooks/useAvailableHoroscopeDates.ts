import { advanceLatestDate } from "../lib/latestBroadcast";
import { useEffect, useState } from "react";

import { useHoroscopeDateContext } from "../context/HoroscopeDateContext";
import { supabase } from "../lib/supabase";

export interface UseAvailableHoroscopeDatesResult {
  dates: { date: string; value: string | null }[];
  loading: boolean;
  error: string | null;
}

type Result = { latest: string | null; dates: string[]; error: string | null };

export function useAvailableHoroscopeDates(enabled: boolean): UseAvailableHoroscopeDatesResult {
  const { latestDate } = useHoroscopeDateContext();
  const [result, setResult] = useState<Result | null>(null);
  const current = result?.latest === latestDate ? result : null;
  const cached = !!current && !current.error && current.dates.length > 0;

  useEffect(() => {
    if (!enabled || cached) return;
    let active = true;

    async function load() {
      try {
        // V2는 완성된 방송만 노출하므로 날짜당 1위 한 행이면 충분하다.
        const { data, error } = await supabase
          .from("resolved_horoscopes_v2")
          .select("date")
          .eq("rank", 1)
          .order("date", { ascending: false })
          .limit(7);
        if (error) throw error;
        const dates = (data ?? []).map((row: { date: string }) => row.date);
        if (!active) return;
        const newest = dates[0];
        if (newest && (!latestDate || newest > latestDate)) {
          advanceLatestDate(newest);
          setResult({ latest: newest, dates, error: null });
        } else {
          setResult({ latest: latestDate, dates, error: null });
        }
      } catch {
        if (active) setResult({ latest: latestDate, dates: [], error: "날짜 목록을 불러올 수 없어요." });
      }
    }

    void load();
    return () => { active = false; };
  }, [enabled, latestDate, cached]);

  return {
    // 첫 행이더라도 실제 최신 방송일과 다르면 사용자가 누른 날짜를 그대로 연다.
    dates: (current?.dates ?? []).map(date => ({
      date,
      value: date === latestDate ? null : date,
    })),
    loading: !current,
    error: current?.error ?? null,
  };
}
