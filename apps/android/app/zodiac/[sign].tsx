import { sourceLabel, usesMezamashi } from '@ohaasa/shared/lib/horoscopePresentation';
import { MezamashiFortune } from '@/src/components/MezamashiFortune';
import { isTodayHoroscope } from '@ohaasa/shared/lib/horoscopeDate';
import {
  ActivityIndicator,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { ShareCard } from '@/src/components/share/ShareCard';
import { useShareHoroscope } from '@ohaasa/shared/hooks/useShareHoroscope';
import { LinearGradient } from 'expo-linear-gradient';
import FontAwesome from '@expo/vector-icons/FontAwesome';
import { Feather } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import {
  CircleDeco,
  MoonDeco,
  StarDeco,
} from '@/src/components/final/ScreenDeco';
import { DatePill } from '@/src/components/final/DatePill';
import { GogoInfoGrid } from '@/src/components/final/GogoInfoGrid';
import { ZodiacHeroCircle } from '@/src/components/final/ZodiacHeroCircle';
import { HoroscopeCard } from '@/src/components/HoroscopeCard';
import { ResponsiveContainer } from '@/src/components/common/ResponsiveContainer';
import { colors, gradients } from '@/src/constants/design';
import { ZODIAC_MAP, type ZodiacSign } from '@ohaasa/shared/constants/zodiac';
import { useAllHoroscopes } from '@ohaasa/shared/hooks/useHoroscope';

// ─── Screen ───────────────────────────────────────────────────

export default function ZodiacDetailScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { sign, date: dateParam } = useLocalSearchParams<{
    sign: string;
    date?: string;
  }>();

  // dateParam이 빈 문자열이거나 없으면 최신 날짜 조회 (기존 진입 방식 유지)
  const targetDate = dateParam || undefined;

  const { horoscopes, broadcastDate, loading, error } = useAllHoroscopes({
    date: targetDate,
  });

  const { cardRef, share, sharing } = useShareHoroscope();

  const validSign =
    typeof sign === 'string' && sign in ZODIAC_MAP
      ? (sign as ZodiacSign)
      : null;

  const zodiac = validSign ? ZODIAC_MAP[validSign] : null;
  const horoscope = validSign
    ? (horoscopes.find((h) => h.zodiac_sign === validSign) ?? null)
    : null;

  return (
    <LinearGradient colors={gradients.screen} style={styles.fill}>
      <CircleDeco x={-50} y={50} size={170} color={colors.sky} opacity={0.11} />
      <CircleDeco
        x={230}
        y={-30}
        size={160}
        color={colors.yellow}
        opacity={0.1}
      />
      <CircleDeco
        x={200}
        y={590}
        size={160}
        color={colors.apricot}
        opacity={0.1}
      />
      <StarDeco x={46} y={128} size={5} color={colors.yellow} opacity={0.26} />
      <StarDeco
        x={294}
        y={108}
        size={4}
        color={colors.apricot}
        opacity={0.22}
      />
      <StarDeco x={28} y={440} size={3} color={colors.yellow} opacity={0.18} />
      <MoonDeco
        x={286}
        y={174}
        size={22}
        color={colors.apricot}
        opacity={0.18}
      />

      <ResponsiveContainer>
        {/* 헤더 */}
        <View style={[styles.backRow, { paddingTop: insets.top + 14 }]}>
          <TouchableOpacity
            onPress={() => router.back()}
            hitSlop={12}
            style={styles.backBtn}
          >
            <FontAwesome
              name="chevron-left"
              size={16}
              color={colors.apricotDark}
            />
          </TouchableOpacity>
          {horoscope && zodiac && (
            <TouchableOpacity
              onPress={share}
              hitSlop={12}
              style={[styles.backBtn, styles.shareBtn]}
              disabled={sharing}
            >
              <Feather
                name="share-2"
                size={16}
                color={sharing ? colors.textSoft : colors.apricotDark}
              />
              <Text
                style={[
                  styles.shareText,
                  sharing && { color: colors.textSoft },
                ]}
              >
                공유하기
              </Text>
            </TouchableOpacity>
          )}
        </View>

        <ScrollView
          contentContainerStyle={styles.content}
          showsVerticalScrollIndicator={false}
          style={styles.scroll}
        >
          {/* DatePill */}
          <View style={styles.pillWrap}>
            <DatePill dateText={broadcastDate ?? ''} />
          </View>

          {loading ? (
            <View style={styles.loadingBox}>
              <ActivityIndicator color={colors.apricotDark} size="large" />
            </View>
          ) : error ? (
            <View style={styles.emptyWrap}>
              <Text style={styles.errorText}>{error}</Text>
            </View>
          ) : !validSign || !zodiac ? (
            <View style={styles.emptyWrap}>
              <Text style={styles.emptyText}>알 수 없는 별자리입니다.</Text>
            </View>
          ) : !horoscope ? (
            <View style={styles.emptyWrap}>
              <Text style={styles.emptyText}>
                {targetDate
                  ? '해당 날짜에 저장된 운세가 없어요.'
                  : '방송 데이터가 없습니다.'}
              </Text>
            </View>
          ) : (
            <>
              {/* Hero */}
              <ZodiacHeroCircle
                zodiac={zodiac}
                rank={horoscope.rank}
                isToday={isTodayHoroscope(horoscope.date)}
              />

              {/* Fortune card */}
              {usesMezamashi(horoscope) && horoscope.mezamashi ? (
                <MezamashiFortune
                  label={sourceLabel(horoscope.source_config)}
                  horoscope={horoscope.mezamashi}
                  showHeading={false}
                />
              ) : (
                <>
                  <HoroscopeCard
                    advice={horoscope.advice_ko ?? horoscope.advice}
                    horoscope={horoscope}
                    style={styles.fortuneCard}
                  />
                  <GogoInfoGrid horoscope={horoscope} style={styles.infoGrid} />
                </>
              )}
            </>
          )}

          <View style={styles.spacer} />
        </ScrollView>
      </ResponsiveContainer>

      {/* 오프스크린 캡처용 ShareCard */}
      {horoscope && zodiac && (
        <View style={styles.offscreen} pointerEvents="none" collapsable={false}>
          <ShareCard ref={cardRef} horoscope={horoscope} zodiac={zodiac} />
        </View>
      )}
    </LinearGradient>
  );
}

const styles = StyleSheet.create({
  fill: {
    flex: 1,
    overflow: 'hidden',
  },
  backRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 20,
    paddingBottom: 8,
    zIndex: 1,
  },
  backBtn: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  shareBtn: {
    width: 'auto',
    flexDirection: 'row',
    gap: 6,
    paddingHorizontal: 6,
  },
  shareText: {
    fontSize: 12,
    lineHeight: 16,
    fontFamily: 'NotoSansKR_600SemiBold',
    includeFontPadding: false,
    color: colors.apricotDark,
  },
  scroll: {
    flex: 1,
    zIndex: 1,
  },
  content: {
    paddingBottom: 96,
  },
  pillWrap: {
    marginTop: 4,
    marginHorizontal: 28,
  },
  loadingBox: {
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 300,
    marginTop: 28,
  },
  emptyWrap: {
    marginTop: 40,
    alignItems: 'center',
    paddingHorizontal: 24,
  },
  emptyText: {
    fontSize: 14,
    color: colors.textMid,
    textAlign: 'center',
    lineHeight: 22,
  },
  errorText: {
    fontSize: 13,
    color: colors.apricotDark,
    textAlign: 'center',
  },

  fortuneCard: {
    marginTop: 22,
    marginHorizontal: 24,
  },

  infoGrid: {
    marginTop: 12,
    marginHorizontal: 24,
  },

  spacer: {
    minHeight: 20,
  },
  offscreen: {
    position: 'absolute',
    left: -9999,
    top: 0,
  },
});
