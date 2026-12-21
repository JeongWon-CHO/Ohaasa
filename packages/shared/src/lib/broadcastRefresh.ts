import type { HoroscopeSource } from "../types/horoscope";

const REFRESH_MS = 60_000;
const KST_OFFSET = 9 * 60 * REFRESH_MS;
const DAY = 24 * 60 * REFRESH_MS;

const START = 5 * 60 * REFRESH_MS;

// 04:59에 받은 메모리 캐시가 05:00 첫 확인을 막지 않도록 한다.
export function isBroadcastFresh(at: number, now = Date.now()): boolean {
  const start = Math.floor((now + KST_OFFSET) / DAY) * DAY - KST_OFFSET + START;
  return now - at < REFRESH_MS && (now < start || at >= start);
}

// 날짜만 필요한 화면은 오늘 날짜가 확인되면 충분하다.
// 발송 출처가 고정되기 전에는 대체 운세가 주 방송으로 교체될 수 있다.
export function nextBroadcastCheck(
  date: string | null,
  source?: HoroscopeSource,
  now = Date.now(),
): number {
  const kst = new Date(now + KST_OFFSET);
  const today = kst.toISOString().slice(0, 10);
  const midnight = Math.floor((now + KST_OFFSET) / DAY) * DAY - KST_OFFSET;
  const start = midnight + START;
  const weekend = kst.getUTCDay() === 0 || kst.getUTCDay() === 6;
  const final = date === today &&
    (source === undefined || source === (weekend ? "gogo" : "ohaasa"));

  if (final) return start + DAY - now;
  if (now < start) return start - now;
  if (now + REFRESH_MS >= midnight + DAY) return start + DAY - now;
  return REFRESH_MS;
}
