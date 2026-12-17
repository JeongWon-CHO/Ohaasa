import AsyncStorage from "@react-native-async-storage/async-storage";
import { useCallback, useState } from "react";
import { useFocusEffect } from "expo-router";
import { AppState } from "react-native";

import { ZODIAC_LIST } from "../constants/zodiac";
import { cachedLatestDate, resolveLatestDate } from "../lib/latestBroadcast";
import { nextBroadcastCheck, isBroadcastFresh } from "../lib/broadcastRefresh";
import { supabase } from "../lib/supabase";
import {
  HOROSCOPE_SOURCE_LABELS,
  type Horoscope,
  type HoroscopeSource,
} from "../types/horoscope";

export interface AllHoroscopesState {
  horoscopes: Horoscope[];
  broadcastDate: string | null; // "2026년 4월 29일 (화) 오하아사" | "2026년 5월 23일 (토) 고고별자리"
  loading: boolean;
  error: string | null;
  refreshFailed?: boolean;
}

export function formatBroadcastDate(
  dateStr: string,
  source: HoroscopeSource,
): string {
  const [year, month, day] = dateStr.split("-").map(Number);
  const weekdays = ["일", "월", "화", "수", "목", "금", "토"];
  const dow = weekdays[new Date(year, month - 1, day).getDay()];
  const label = HOROSCOPE_SOURCE_LABELS[source];
  return `${year}년 ${month}월 ${day}일 (${dow}) ${label}`;
}

let lastSaved: Horoscope[] | undefined;
const LAST_BROADCAST = "ohaasa:last-broadcast:v1";

function completeBroadcast(rows: Horoscope[]): boolean {
  return Array.isArray(rows) && rows.length === 12 &&
    rows.every(row => row && /^\d{4}-\d{2}-\d{2}$/.test(row.date) &&
      row.date === rows[0].date && row.source === rows[0].source &&
      Object.prototype.hasOwnProperty.call(HOROSCOPE_SOURCE_LABELS, row.source) &&
      ZODIAC_LIST.some(zodiac => zodiac.sign === row.zodiac_sign) && typeof row.advice === "string" &&
      Number.isInteger(row.rank) && row.rank >= 1 && row.rank <= 12) &&
    new Set(rows.map(row => row.zodiac_sign)).size === 12;
}

async function readLastBroadcast(): Promise<Horoscope[] | null> {
  try {
    const raw = await AsyncStorage.getItem(LAST_BROADCAST);
    const rows = raw && JSON.parse(raw);
    return completeBroadcast(rows) ? rows : null;
  } catch {
    return null;
  }
}

/**
 * 명시 컬럼. `select('*')`는 앱이 안 읽는 `id`·`created_at`까지 12행 분량을 끌고 온다.
 * 컬럼을 다시 늘리려면 `types/horoscope.ts`의 인터페이스도 같이 고쳐야 한다.
 */
const HOROSCOPE_COLUMNS = [
  "date",
  "zodiac_sign",
  "zodiac_name",
  "rank",
  "advice",
  "advice_ko",
  "source",
  "mezamashi",
  "lucky_place",
  "lucky_place_ko",
  "lucky_item_ohaasa",
  "lucky_item_ohaasa_ko",
  "lucky_color",
  "lucky_item",
  "lucky_color_ko",
  "lucky_item_ko",
  "money_score",
  "love_score",
  "work_score",
  "health_score",
].join(",");

/**
 * 날짜별 조회 결과를 앱 세션 동안 캐시한다.
 *
 * 같은 날짜의 12행을 홈(`HoroscopeStrip`) · 운세 · 순위 · 별자리상세 · 데일리리뷰가
 * **각자 독립적으로** 받아 갔다. 짧은 시간에는 같은 응답을 재사용하되,
 * 늦게 복구된 고고가 우선 선택될 수 있어 날짜별 캐시에도 TTL을 적용한다.
 */
const rowCache = new Map<string, { rows: Horoscope[]; at: number }>();

/** 같은 날짜를 동시에 요청하면 한 번만 나가게 한다 — 화면 전환 중 두 곳이 같이 뜨는 경우가 있다. */
const inFlight = new Map<string, Promise<Horoscope[]>>();

async function fetchRows(date: string): Promise<Horoscope[]> {
  const cached = rowCache.get(date);
  if (cached && isBroadcastFresh(cached.at)) return cached.rows;

  const pending = inFlight.get(date);
  if (pending) return pending;

  const promise = (async () => {
    const { data, error } = await supabase
      .from("resolved_horoscopes")
      .select(HOROSCOPE_COLUMNS)
      .eq("date", date)
      .order("rank", { ascending: true });

    if (error) throw error;

    const rows = (data ?? []) as unknown as Horoscope[];
    // 빈 결과는 캐시하지 않는다 — 크론이 늦은 날 "그날은 운세가 없다"가 세션 내내 눌러앉는다.
    if (rows.length > 0) rowCache.set(date, { rows, at: Date.now() });
    return rows;
  })().finally(() => {
    inFlight.delete(date);
  });

  inFlight.set(date, promise);
  return promise;
}

/** 캐시만으로 즉시 답할 수 있으면 그 값을. 최신 날짜는 TTL 안일 때만 인정한다. */
function cacheHit(
  date: string | null,
): { date: string; rows: Horoscope[] } | null {
  const resolved = date ?? cachedLatestDate();
  if (!resolved) return null;

  const rows = rowCache.get(resolved);
  return rows && isBroadcastFresh(rows.at)
    ? { date: resolved, rows: rows.rows }
    : null;
}

function loadedState(date: string, rows: Horoscope[]): AllHoroscopesState {
  return {
    horoscopes: rows,
    broadcastDate: rows.length
      ? formatBroadcastDate(date, rows[0].source)
      : null,
    loading: false,
    error: null,
  };
}

const EMPTY_STATE: AllHoroscopesState = {
  horoscopes: [],
  broadcastDate: null,
  loading: true,
  error: null,
};

interface UseAllHoroscopesOptions {
  date?: string | null; // 지정하면 해당 날짜 조회, null/undefined면 최신 날짜 조회
}

export function useAllHoroscopes(
  options?: UseAllHoroscopesOptions,
): AllHoroscopesState & { retry: () => void } {
  const [revision, setRevision] = useState(0);
  const retry = useCallback(() => setRevision(n => n + 1), []);
  const targetDate = options?.date ?? null;

  // 캐시가 있으면 첫 렌더부터 데이터를 들고 시작한다 — 홈의 운세 줄이 매번 깜빡이지 않게.
  const [state, setState] = useState<AllHoroscopesState>(() => {
    const hit = cacheHit(targetDate);
    return hit ? loadedState(hit.date, hit.rows) : EMPTY_STATE;
  });

  useFocusEffect(
    useCallback(() => {
      let isMounted = true;

      // 저장된 최신 방송은 날짜를 직접 선택한 화면에 사용하지 않는다.
      const hit = cacheHit(targetDate);
      const fallback = hit || targetDate ? null : readLastBroadcast();
      let settled = false;
      let pending = false;
      let timer: ReturnType<typeof setTimeout> | undefined;

      setState(hit ? loadedState(hit.date, hit.rows) : EMPTY_STATE);
      void fallback?.then(rows => {
        if (isMounted && !settled && rows) setState(loadedState(rows[0].date, rows));
      });

      async function load() {
        if (pending) return;
        clearTimeout(timer);
        pending = true;
        let broadcast: Horoscope | undefined;
        try {
          const resolvedDate = targetDate ?? (await resolveLatestDate());
          if (!isMounted) return;
          const rows = resolvedDate ? await fetchRows(resolvedDate) : [];
          if (!isMounted) return;
          settled = true;
          if (!targetDate && completeBroadcast(rows)) broadcast = rows[0];
          if (broadcast && rows !== lastSaved) {
            lastSaved = rows;
            void AsyncStorage.setItem(LAST_BROADCAST, JSON.stringify(rows)).catch(() => {
              if (lastSaved === rows) lastSaved = undefined;
            });
          }
          setState(resolvedDate ? loadedState(resolvedDate, rows) : { ...EMPTY_STATE, loading: false });
        } catch {
          const saved = await fallback;
          if (!isMounted) return;
          settled = true;
          setState(previous => {
            const cached = previous.horoscopes.length ? previous :
              saved ? loadedState(saved[0].date, saved) : null;
            return cached ? { ...cached, refreshFailed: true } : {
              ...EMPTY_STATE, loading: false, error: "운세를 불러오지 못했어요.",
            };
          });
        } finally {
          pending = false;
          if (isMounted && !targetDate) {
            timer = setTimeout(() => {
              if (AppState.currentState === "active") void load();
            }, nextBroadcastCheck(broadcast?.date ?? null, broadcast?.source));
          }
        }
      }

      load();
      const subscription = AppState.addEventListener("change", (value) => {
        if (value === "active") void load();
      });
      return () => {
        isMounted = false;
        subscription.remove();
        clearTimeout(timer);
      };
    }, [targetDate, revision]),
  );

  return { ...state, retry };
}
