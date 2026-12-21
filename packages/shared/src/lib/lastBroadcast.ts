import type { Horoscope, SourceConfig } from "../types/horoscope";
import { completeBroadcast } from "./broadcastHoroscopes";

export const LAST_BROADCAST = "ohaasa:last-broadcast:v2";

// Frozen V1 presentation only. V2 rows always use the server policy.
const legacy = new Map<string, SourceConfig>([
  [
    "ohaasa",
    {
      source_label: "오하아사",
      display_type: "standard",
      score_max: null,
      show_lucky_color: false,
      show_lucky_item: true,
      show_scores: false,
    },
  ],
  [
    "gogo",
    {
      source_label: "고고별자리",
      display_type: "standard",
      score_max: 6,
      show_lucky_color: true,
      show_lucky_item: true,
      show_scores: true,
    },
  ],
  [
    "mezamashi",
    {
      source_label: "메자마시",
      display_type: "mezamashi",
      score_max: null,
      show_lucky_color: false,
      show_lucky_item: false,
      show_scores: false,
    },
  ],
]);

export async function readLastBroadcast(
  getItem: (key: string) => Promise<string | null>,
): Promise<Horoscope[] | null> {
  try {
    const current = await getItem(LAST_BROADCAST);
    const raw = current ?? (await getItem("ohaasa:last-broadcast:v1"));
    if (!raw) return null;
    const rows: Horoscope[] = JSON.parse(raw);
    if (!completeBroadcast(rows)) return null;
    if (current !== null) return rows;
    const source_config = legacy.get(rows[0].source);
    return rows.map((row) => ({ ...row, source_config }));
  } catch {
    return null;
  }
}
