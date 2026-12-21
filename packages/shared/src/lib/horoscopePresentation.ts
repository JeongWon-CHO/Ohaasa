import type { Horoscope, SourceConfig } from "../types/horoscope";

export function sourceLabel(
  config?: Pick<SourceConfig, "source_label"> | null,
) {
  const label = config?.source_label;
  return typeof label === "string" && label.trim()
    ? label.trim()
    : "오늘의 운세";
}

export function usesMezamashi(row: Horoscope) {
  return row.source_config?.display_type === "mezamashi" && !!row.mezamashi;
}

export function standardInfo(row: Horoscope) {
  const config = row.source_config;
  const max = config?.score_max ?? 0;
  return {
    scale:
      config?.show_scores === true &&
      Number.isInteger(max) &&
      max >= 1 &&
      max <= 10
        ? max
        : 0,
    luckyItem:
      config?.show_lucky_item === true
        ? (row.lucky_item_ohaasa_ko ??
          row.lucky_item_ohaasa ??
          row.lucky_item_ko ??
          row.lucky_item ??
          null)
        : null,
    luckyColor:
      config?.show_lucky_color === true
        ? (row.lucky_color_ko ?? row.lucky_color ?? null)
        : null,
  };
}
