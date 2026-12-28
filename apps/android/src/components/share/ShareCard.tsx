import { sourceLabel, standardInfo, usesMezamashi } from '@ohaasa/shared/lib/horoscopePresentation';
import { MezamashiShareCard } from './MezamashiShareCard';
import { forwardRef } from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import FontAwesome from '@expo/vector-icons/FontAwesome';
import { ZodiacHeroCircle } from '@/src/components/final/ZodiacHeroCircle';
import { colors, gradients } from '@/src/constants/design';
import type { ZodiacInfo } from '@ohaasa/shared/constants/zodiac';
import type { Horoscope } from '@ohaasa/shared/types/horoscope';

export const CARD_WIDTH = 360;
export const CARD_HEIGHT = 640;

interface ShareCardProps {
  horoscope: Horoscope;
  zodiac: ZodiacInfo;
}

function formatShareDate(dateStr: string, label: string): string {
  const [, month, day] = dateStr.split('-').map(Number);
  return `${month}월 ${day}일 ${label}`;
}

function LuckyRow({
  label,
  value,
  inline = false,
}: {
  label: string;
  value: string | null;
  inline?: boolean;
}) {
  if (value === null) return null;
  return (
    <View style={[infoStyles.row, inline && infoStyles.inlineRow]}>
      <Text allowFontScaling={false} style={infoStyles.rowLabel}>{label}</Text>
      <View
        style={[
          infoStyles.rowValueContainer,
          inline && infoStyles.inlineValueContainer,
        ]}
      >
        <View
          style={[infoStyles.wordsRow, inline && infoStyles.inlineWordsRow]}
        >
          {value.split(' ').map((word, i) => (
            <Text allowFontScaling={false} key={i} style={infoStyles.rowValue}>
              {word}
            </Text>
          ))}
        </View>
      </View>
    </View>
  );
}

function ShareInfoGrid({
  horoscope,
  inline = false,
}: {
  horoscope: Horoscope;
  inline?: boolean;
}) {
  const { scale, luckyItem, luckyColor } = standardInfo(horoscope);

  const hasLucky =
    luckyColor !== null || luckyItem !== null || horoscope.lucky_place !== null;
  const hasScore =
    scale > 0 &&
    ((horoscope.love_score !== null && horoscope.love_score > 0) ||
      (horoscope.work_score !== null && horoscope.work_score > 0) ||
      (horoscope.money_score !== null && horoscope.money_score > 0) ||
      (horoscope.health_score !== null && horoscope.health_score > 0));

  if (inline) {
    if (hasScore || !hasLucky) return null;
    return (
      <View style={infoStyles.inlineLucky}>
        <LuckyRow
          label="행운의 장소"
          value={horoscope.lucky_place_ko ?? horoscope.lucky_place}
          inline
        />
        <LuckyRow label="행운의 컬러" value={luckyColor} inline />
        <LuckyRow label="행운 아이템" value={luckyItem} inline />
      </View>
    );
  }

  if (!hasScore) return null;

  const scoreRows = [
    { label: '연애', value: horoscope.love_score },
    { label: '직장', value: horoscope.work_score },
    { label: '금운', value: horoscope.money_score },
    { label: '건강', value: horoscope.health_score },
  ].filter((r) => r.value !== null && r.value > 0);

  return (
    <View style={infoStyles.grid}>
      {hasLucky && (
        <View style={infoStyles.card}>
          <Text allowFontScaling={false} style={infoStyles.cardHeader}>행운 아이템</Text>
          <LuckyRow
            label="장소"
            value={horoscope.lucky_place_ko ?? horoscope.lucky_place}
          />
          <LuckyRow label="컬러" value={luckyColor} />
          <LuckyRow label="아이템" value={luckyItem} />
        </View>
      )}
      {hasScore && (
        <View style={infoStyles.card}>
          <Text allowFontScaling={false} style={infoStyles.cardHeader}>오늘의 운 ✦</Text>
          {scoreRows.map(({ label, value }) => (
            <View key={label} style={infoStyles.starRow}>
              <Text allowFontScaling={false} style={infoStyles.starLabel}>{label}</Text>
              <View style={infoStyles.stars}>
                {Array.from({ length: scale }).map((_, i) => (
                  <FontAwesome
                    key={i}
                    name="star"
                    size={11}
                    color={i < value! ? colors.yellow : colors.cream3}
                  />
                ))}
              </View>
            </View>
          ))}
        </View>
      )}
    </View>
  );
}

export const ShareCard = forwardRef<View, ShareCardProps>(
  ({ horoscope, zodiac }, ref) => {
    if (usesMezamashi(horoscope) && horoscope.mezamashi) {
      return (
        <MezamashiShareCard
          label={sourceLabel(horoscope.source_config)}
          ref={ref}
          horoscope={horoscope.mezamashi}
          zodiac={zodiac}
        />
      );
    }

    const dateLabel = formatShareDate(horoscope.date, sourceLabel(horoscope.source_config));
    const advice = horoscope.advice_ko ?? horoscope.advice;
    const adviceFontSize = (advice?.length ?? 0) > 55 ? 11 : 12;

    return (
      <View ref={ref} style={styles.wrapper} collapsable={false}>
        <LinearGradient colors={gradients.screen} style={styles.card}>
          <View style={styles.content}>
            {/* 날짜 */}
            <Text allowFontScaling={false} style={styles.header}>✦ {dateLabel} ✦</Text>

            {/* 바로 위에 날짜가 있어 "오늘의 운세" 문구는 생략한다. */}
            <ZodiacHeroCircle
              zodiac={zodiac}
              rank={horoscope.rank}
              variant="share"
            />

            {/* 조언 · 행운 아이템 */}
            <View style={styles.bottomGroup}>
              <View style={styles.adviceBox}>
                <View style={styles.adviceContent}>
                  <Text
                    allowFontScaling={false}
                    style={[styles.advice, { fontSize: adviceFontSize }]}
                    textBreakStrategy="simple"
                  >
                    {advice}
                  </Text>
                </View>
                <ShareInfoGrid horoscope={horoscope} inline />
              </View>

              <ShareInfoGrid horoscope={horoscope} />
            </View>
          </View>
        </LinearGradient>
      </View>
    );
  },
);

const styles = StyleSheet.create({
  wrapper: {
    width: CARD_WIDTH,
    height: CARD_HEIGHT,
  },
  card: {
    flex: 1,
    paddingHorizontal: 32,
    paddingTop: 64,
    paddingBottom: 84,
  },
  content: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 20,
  },
  header: {
    fontSize: 12,
    lineHeight: 16,
    fontFamily: 'NotoSansKR_400Regular',
    includeFontPadding: false,
    color: colors.textSoft,
    letterSpacing: 1.2,
    textAlign: 'center',
  },
  adviceBox: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 16,
    backgroundColor: 'rgba(255,253,249,0.75)',
    paddingHorizontal: 16,
    paddingVertical: 14,
    width: '100%',
  },
  adviceContent: {
    maxHeight: 7 * (Platform.OS === 'android' ? 22 : 20),
    overflow: 'hidden',
  },
  advice: {
    fontSize: 13,
    fontFamily: 'NotoSansKR_300Light',
    color: colors.text,
    lineHeight: Platform.OS === 'android' ? 22 : 20,
    textAlign: 'center',
  },
  bottomGroup: {
    alignItems: 'center',
    gap: 12,
    width: '100%',
  },
});

const infoStyles = StyleSheet.create({
  inlineLucky: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.cream3,
    marginTop: 14,
    paddingTop: 14,
  },
  inlineRow: {
    justifyContent: 'center',
  },
  inlineValueContainer: {
    flex: 0,
    flexShrink: 1,
  },
  inlineWordsRow: {
    justifyContent: 'flex-start',
  },
  grid: {
    flexDirection: 'row',
    gap: 16,
    width: '100%',
  },
  card: {
    flex: 1,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 12,
    backgroundColor: 'rgba(255,253,249,0.75)',
    padding: 12,
  },
  cardHeader: {
    fontSize: 10,
    fontFamily: 'NotoSansKR_400Regular',
    includeFontPadding: false,
    color: colors.textSoft,
    letterSpacing: 1,
    marginBottom: 10,
  },
  row: {
    flexDirection: 'row',
    gap: 8,
    marginBottom: 4,
  },
  rowLabel: {
    fontSize: 11,
    fontFamily: 'NotoSansKR_400Regular',
    includeFontPadding: false,
    color: colors.textSoft,
    flexShrink: 0,
  },
  rowValueContainer: {
    flex: 1,
  },
  wordsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'flex-end',
    columnGap: 3,
  },
  rowValue: {
    fontSize: 11,
    fontFamily: 'NotoSansKR_400Regular',
    lineHeight: 16,
    includeFontPadding: false,
    color: colors.textMid,
  },
  starRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 4,
  },
  starLabel: {
    fontSize: 11,
    fontFamily: 'NotoSansKR_400Regular',
    includeFontPadding: false,
    color: colors.textSoft,
    width: 28,
  },
  stars: {
    flexDirection: 'row',
    gap: 2,
  },
});
