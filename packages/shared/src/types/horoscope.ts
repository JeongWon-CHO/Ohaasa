import type { ZodiacSign } from "../constants/zodiac";
import type { MezamashiHoroscope } from "./mezamashi";

export type HoroscopeSource = string;

export interface SourceConfig {
  source_label: string;
  display_type: string;
  score_max: number | null;
  show_lucky_color: boolean;
  show_lucky_item: boolean;
  show_scores: boolean;
}

// id·created_at은 스키마엔 있지만 앱이 읽지 않아 select에서 뺐다(순위 리스트 key도 zodiac_sign이다).
// 다시 쓰려면 useHoroscope.ts의 HOROSCOPE_COLUMNS에 먼저 넣어야 한다 — 안 그러면 undefined가 온다.
export interface Horoscope {
  date: string; // "2026-04-29" (Supabase DATE → string)
  zodiac_sign: ZodiacSign;
  zodiac_name: string; // 일본어 별자리명 (うお座 등)
  rank: number; // 1-12
  advice: string; // \n 정규화된 일본어 원문 조언 텍스트
  advice_ko: string | null; // GPT 번역된 한국어 조언. null이면 advice(원문)로 fallback
  source: HoroscopeSource;
  source_config?: SourceConfig | null;
  source_pinned?: boolean;
  mezamashi?: MezamashiHoroscope | null;
  // 기존 오하아사 행운 장소 기록 — 새 데이터에서는 null, 고고에서는 항상 null
  lucky_place: string | null;
  lucky_place_ko: string | null; // null이면 lucky_place(원문)로 fallback
  // 오하아사 평일 아이템 — null이면 기존 고고 아이템으로 fallback
  lucky_item_ohaasa: string | null;
  lucky_item_ohaasa_ko: string | null; // null이면 lucky_item_ohaasa(원문)로 fallback
  // WICH는 건강운 없이 5점 만점. 고고별자리 필드 — 평일에는 컬러·점수만, 주말에는 아이템도 제공
  lucky_color: string | null;
  lucky_item: string | null;
  lucky_color_ko: string | null; // 한국어 번역. null이면 lucky_color(원문)로 fallback
  lucky_item_ko: string | null; // 한국어 번역. null이면 lucky_item(원문)로 fallback
  money_score: number | null;
  love_score: number | null;
  work_score: number | null;
  health_score: number | null;
}
