import { forwardRef } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import type { ZodiacInfo } from '@ohaasa/shared/constants/zodiac';
import type { MezamashiHoroscope } from '@ohaasa/shared/types/mezamashi';

import { ZodiacHeroCircle } from '@/src/components/final/ZodiacHeroCircle';
import { colors, gradients } from '@/src/constants/design';

interface MezamashiShareCardProps {
  label: string;
  horoscope: MezamashiHoroscope;
  zodiac: ZodiacInfo;
}

function InfoRow({ label, value }: { label: string; value: string | null }) {
  if (!value) return null;
  return (
    <View style={styles.row}>
      <Text allowFontScaling={false} style={styles.label}>{label}</Text>
      <Text allowFontScaling={false} style={styles.value} lineBreakStrategyIOS="hangul-word">
        {value}
      </Text>
    </View>
  );
}

/** 인스타 스토리 비율(9:16)로 고정한다. 1위·12위의 추가 항목은 앱 화면에서만 보여준다. */
export const MezamashiShareCard = forwardRef<View, MezamashiShareCardProps>(
  function MezamashiShareCard({ horoscope, zodiac, label }, ref) {
    const [, month, day] = horoscope.date.split('-').map(Number);

    return (
      <View ref={ref} style={styles.wrapper} collapsable={false}>
        <LinearGradient colors={gradients.screen} style={styles.card}>
          <View style={styles.heading}>
            <Text allowFontScaling={false} style={styles.date}>
              ✦ {month}월 {day}일 {label} ✦
            </Text>
            {/* 바로 위에 날짜가 있어 "오늘의 운세" 문구는 생략한다. */}
            <ZodiacHeroCircle
              zodiac={zodiac}
              rank={horoscope.rank}
              variant="share"
            />
          </View>

          <View style={styles.panel}>
            <Text allowFontScaling={false} style={styles.advice} lineBreakStrategyIOS="hangul-word">
              {horoscope.advice_ko ?? horoscope.advice}
            </Text>
          </View>

          <View style={styles.panel}>
            <Text allowFontScaling={false} style={styles.sectionTitle}>오늘의 행운</Text>
            <InfoRow
              label="행운 포인트"
              value={horoscope.lucky_point_ko ?? horoscope.lucky_point}
            />
            <InfoRow
              label="행운의 색상"
              value={horoscope.lucky_color_ko ?? horoscope.lucky_color}
            />
          </View>
        </LinearGradient>
      </View>
    );
  },
);

const styles = StyleSheet.create({
  wrapper: {
    width: 360,
    flexShrink: 0,
  },
  card: {
    height: 640,
    justifyContent: 'center',
    paddingHorizontal: 28,
    paddingVertical: 36,
    gap: 16,
  },
  heading: {
    alignItems: 'center',
    flexShrink: 0,
    gap: 20,
    marginBottom: 8,
  },
  date: {
    fontFamily: 'NotoSansKR_400Regular',
    fontSize: 12,
    lineHeight: 18,
    color: colors.textSoft,
    textAlign: 'center',
    letterSpacing: 1,
  },
  panel: {
    flexShrink: 0,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 16,
    backgroundColor: 'rgba(255,253,249,0.75)',
    padding: 16,
    gap: 10,
  },
  advice: {
    fontFamily: 'NotoSansKR_300Light',
    fontSize: 12,
    lineHeight: 21,
    color: colors.textMid,
    textAlign: 'center',
  },
  sectionTitle: {
    fontFamily: 'NotoSansKR_500Medium',
    fontSize: 11,
    lineHeight: 18,
    color: colors.textMid,
    marginBottom: 2,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
    flexShrink: 0,
  },
  label: {
    width: 70,
    flexShrink: 0,
    fontFamily: 'NotoSansKR_400Regular',
    fontSize: 11,
    lineHeight: 18,
    color: colors.textSoft,
  },
  value: {
    flex: 1,
    minWidth: 0,
    fontFamily: 'NotoSansKR_400Regular',
    fontSize: 11,
    lineHeight: 18,
    color: colors.textMid,
    textAlign: 'right',
  },
});
