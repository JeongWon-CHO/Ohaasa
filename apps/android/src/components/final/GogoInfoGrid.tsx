import { standardInfo } from '@ohaasa/shared/lib/horoscopePresentation';
import {
  Platform,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import FontAwesome from "@expo/vector-icons/FontAwesome";

import { colors } from "@/src/constants/design";
import { type Horoscope } from "@ohaasa/shared/types/horoscope";
import { FinalCard } from "./FinalCard";

interface GogoInfoGridProps {
  horoscope: Horoscope;
  inline?: boolean;
  style?: StyleProp<ViewStyle>;
}

function LuckyRow({ label, value, inline = false }: { label: string; value: string | null; inline?: boolean }) {
  if (value === null) return null;
  return (
    <View style={[styles.luckyRow, inline && styles.inlineLuckyRow]}>
      <Text style={styles.rowLabel}>{label}</Text>
      <Text style={[styles.rowValue, inline && styles.inlineRowValue]}>{value}</Text>
    </View>
  );
}

function StarRow({ label, value, scale }: { label: string; value: number | null; scale: number }) {
  if (value === null || value === undefined || value <= 0) return null;
  const filled = Math.min(value, scale);
  return (
    <View style={styles.starRow}>
      <Text style={[styles.rowLabel, styles.starLabel]}>{label}</Text>
      <View style={styles.stars}>
        {Array.from({ length: scale }).map((_, i) => (
          <FontAwesome
            key={i}
            name="star"
            size={12}
            color={i < filled ? colors.yellow : colors.cream3}
          />
        ))}
      </View>
    </View>
  );
}

export function GogoInfoGrid({ horoscope, inline = false, style }: GogoInfoGridProps) {
  const { scale, luckyItem, luckyColor } = standardInfo(horoscope);

  const hasLucky =
    luckyColor !== null ||
    luckyItem !== null ||
    horoscope.lucky_place !== null;
  const hasScore = scale > 0 && (
    (horoscope.love_score !== null && horoscope.love_score > 0) ||
    (horoscope.work_score !== null && horoscope.work_score > 0) ||
    (horoscope.money_score !== null && horoscope.money_score > 0) ||
    (horoscope.health_score !== null && horoscope.health_score > 0)
  );

  // 점수가 없으면 행운 정보를 운세 본문 안에만 표시한다.
  if (inline) {
    if (hasScore || !hasLucky) return null;
    return (
      <View style={styles.inlineLucky}>
        <LuckyRow
          label="행운의 장소"
          inline
          value={horoscope.lucky_place_ko ?? horoscope.lucky_place}
        />
        <LuckyRow label="행운의 컬러" value={luckyColor} inline />
        <LuckyRow label="행운 아이템" value={luckyItem} inline />
      </View>
    );
  }

  if (!hasScore) return null;

  return (
    <View style={[styles.infoGrid, style]}>
      {hasLucky && (
        <FinalCard style={styles.gridCard}>
          <Text style={styles.gridHeader}>행운 아이템</Text>
          <LuckyRow
            label="장소"
            value={horoscope.lucky_place_ko ?? horoscope.lucky_place}
          />
          <LuckyRow
            label="컬러"
            value={luckyColor}
          />
          <LuckyRow
            label="아이템"
            value={luckyItem}
          />
        </FinalCard>
      )}

      {hasScore && (
        <FinalCard style={styles.gridCard}>
          <Text style={styles.gridHeader}>오늘의 운 ✦</Text>
          <StarRow scale={scale} label="연애" value={horoscope.love_score} />
          <StarRow scale={scale} label="직장" value={horoscope.work_score} />
          <StarRow scale={scale} label="금운" value={horoscope.money_score} />
          <StarRow scale={scale} label="건강" value={horoscope.health_score} />
        </FinalCard>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  inlineLucky: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.cream3,
    marginTop: 14,
    paddingTop: 14,
  },
  infoGrid: {
    flexDirection: "row",
    gap: 10,
  },
  gridCard: {
    flex: 1,
    padding: 12,
  },
  gridHeader: {
    fontSize: 10,
    fontFamily: "NotoSansKR_400Regular",
    includeFontPadding: false,
    color: colors.textSoft,
    letterSpacing: 1.08,
    marginBottom: 8,
  },
  luckyRow: {
    flexDirection: "row",
    gap: 8,
    marginBottom: Platform.OS === "ios" ? 6 : 4,
  },
  starRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    marginBottom: Platform.OS === "ios" ? 6 : 4,
  },
  rowLabel: {
    fontSize: 12,
    fontFamily: "NotoSansKR_400Regular",
    includeFontPadding: false,
    color: colors.textSoft,
    flexShrink: 0,
  },
  starLabel: {
    minWidth: 34,
  },
  rowValue: {
    flex: 1,
    fontSize: 12,
    lineHeight: 18,
    fontFamily: "NotoSansKR_400Regular",
    includeFontPadding: false,
    color: colors.textMid,
    textAlign: "right",
  },
  inlineLuckyRow: {
    justifyContent: "center",
  },
  inlineRowValue: {
    flex: 0,
    flexShrink: 1,
    textAlign: "left",
  },
  stars: {
    flexDirection: "row",
    gap: 2,
  },
});
