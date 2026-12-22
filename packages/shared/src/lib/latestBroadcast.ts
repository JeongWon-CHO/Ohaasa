import { supabase } from "./supabase";
import { isBroadcastFresh } from "./broadcastRefresh";

let latestDateCache: { date: string; at: number } | null = null;

// 홈과 컨텍스트의 조회 시점이 달라도 새 방송일을 즉시 공유한다.
const listeners = new Set<(date: string) => void>();

export function subscribeLatestDate(listener: (date: string) => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

let pending: Promise<string | null> | undefined;

export function cachedLatestDate(): string | null {
  return latestDateCache && isBroadcastFresh(latestDateCache.at)
    ? latestDateCache.date : null;
}

export async function resolveLatestDate(): Promise<string | null> {
  if (latestDateCache && isBroadcastFresh(latestDateCache.at)) {
    return latestDateCache.date;
  }

  // 홈과 날짜 컨텍스트가 동시에 조회해도 요청은 하나만 보낸다.
  pending ??= fetchLatestDate().finally(() => { pending = undefined; });
  return pending;
}

async function fetchLatestDate(): Promise<string | null> {
  const { data, error } = await supabase
    .from("resolved_horoscopes_v2")
    .select("date")
    .order("date", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) throw error;

  const date = (data as { date: string } | null)?.date ?? null;
  if (date) {
    const changed = latestDateCache?.date !== date;
    latestDateCache = { date, at: Date.now() };
    if (changed) listeners.forEach(listener => listener(date));
  } else {
    latestDateCache = null;
  }
  return date;
}
