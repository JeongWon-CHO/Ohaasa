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

function publishDate(date: string) {
  const changed = latestDateCache?.date !== date;
  latestDateCache = { date, at: Date.now() };
  if (changed) listeners.forEach(listener => listener(date));
}

export function advanceLatestDate(date: string) {
  if (!latestDateCache || date > latestDateCache.date) publishDate(date);
}

async function fetchLatestDate(): Promise<string | null> {
  const before = latestDateCache;
  const { data, error } = await supabase
    .from("resolved_horoscopes_v2")
    .select("date")
    .order("date", { ascending: false })
    .limit(1)
    .maybeSingle();

  const date = (data as { date: string } | null)?.date ?? null;
  // 조회 도중 날짜 목록이 먼저 갱신됐다면 늦게 도착한 응답으로 되돌리지 않는다.
  if (latestDateCache && latestDateCache !== before && (!date || date <= latestDateCache.date)) {
    return latestDateCache.date;
  }
  if (error) throw error;
  if (date) publishDate(date);
  else latestDateCache = null;
  return date;
}
