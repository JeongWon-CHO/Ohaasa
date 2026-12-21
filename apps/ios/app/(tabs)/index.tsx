import { sourceLabel, usesMezamashi } from '@ohaasa/shared/lib/horoscopePresentation';
import { MezamashiFortune } from '@/src/components/MezamashiFortune';
import { isTodayHoroscope } from '@ohaasa/shared/lib/horoscopeDate';
import { useCallback, useRef, useState } from 'react';
import { router, useFocusEffect } from 'expo-router';
import {
  ActivityIndicator,
  Linking,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';

import { StarfieldDeco } from '@/src/components/final/ScreenDeco';
import { DatePill } from '@/src/components/final/DatePill';
import { RankingRow } from '@/src/components/final/RankingRow';
import { FinalHeader } from '@/src/components/final/FinalHeader';
import { GogoInfoGrid } from '@/src/components/final/GogoInfoGrid';
import { ZodiacHeroCircle } from '@/src/components/final/ZodiacHeroCircle';
import { HoroscopeCard } from '@/src/components/HoroscopeCard';
import { HoroscopeDateSheet } from '@/src/components/HoroscopeDateSheet';
import { MediaDeniedSheet } from '@/src/components/MediaDeniedSheet';
import { PushPermissionSheet } from '@/src/components/PushPermissionSheet';
import { ShareCard } from '@/src/components/share/ShareCard';
import { Toast } from '@/src/components/common/Toast';
import { useHoroscopeDateContext } from '@ohaasa/shared/context/HoroscopeDateContext';
import { colors, gradients, layout, spacing } from '@/src/constants/design';
import { ZODIAC_MAP } from '@ohaasa/shared/constants/zodiac';
import { useAllHoroscopes } from '@ohaasa/shared/hooks/useHoroscope';
import { usePushPermissionPrompt } from '@/src/hooks/usePushPermissionPrompt';
import { useShareHoroscope } from '@ohaasa/shared/hooks/useShareHoroscope';
import { useToast } from '@ohaasa/shared/hooks/useToast';
import { useZodiac } from '@ohaasa/shared/hooks/useZodiac';

const COPY = {
  headerToday: '오늘도 좋은 하루 되세요 ☀️',
  headerPast: '그날의 운세를 다시 보고 있어요 ✨',
  noZodiac: '별자리를 선택해주세요.',
  noData: '방송 데이터가 없습니다.',
  noDateData: '해당 날짜에 저장된 운세가 없어요.\n다른 날짜를 선택해 주세요.',
};

export default function TodayScreen() {
  const { showToast, toastProps } = useToast();
  const {
    cardRef,
    share,
    sharing,
    saveImage,
    saving,
    mediaDeniedSheetVisible,
    closeMediaDeniedSheet,
  } = useShareHoroscope({
    showToast,
  });

  const { selectedDate, setSelectedDate } = useHoroscopeDateContext();

  const {
    zodiacSign,
    loading: zodiacLoading,
    error: zodiacError,
  } = useZodiac();
  const {
    horoscopes,
    broadcastDate,
    loading: horoscopeLoading,
    error: horoscopeError,
    refreshFailed,
    retry,
  } = useAllHoroscopes({ date: selectedDate });

  const loading = zodiacLoading || horoscopeLoading;
  const error = zodiacError ?? horoscopeError;
  const zodiac = zodiacSign ? ZODIAC_MAP[zodiacSign] : null;
  const horoscope = zodiacSign
    ? (horoscopes.find((h) => h.zodiac_sign === zodiacSign) ?? null)
    : null;

  // 빈 상태 문구: 별자리 없음 / 특정 날짜에 데이터 없음 / 최신 데이터 없음
  const emptyText =
    zodiacSign === null
      ? COPY.noZodiac
      : selectedDate !== null && horoscopes.length === 0
        ? COPY.noDateData
        : COPY.noData;

  const scrollRef = useRef<ScrollView>(null);
  const [dateSheetVisible, setDateSheetVisible] = useState(false);
  const navigatingRef = useRef(false);
  const multiTouchRef = useRef(false);

  useFocusEffect(
    useCallback(() => {
      if (!navigatingRef.current) {
        scrollRef.current?.scrollTo({ y: 0, animated: false });
      }
      navigatingRef.current = false;
      multiTouchRef.current = false;
    }, []),
  );

  const { pushSheetVisible, handlePushAccept, handlePushDecline } =
    usePushPermissionPrompt({ loading, zodiacSign });

  const isToday = isTodayHoroscope(horoscope?.date);
  const rankPillText = isToday
    ? `오늘의 운세 ${horoscope?.rank}위`
    : `그날의 운세 ${horoscope?.rank}위`;

  return (
    <LinearGradient colors={gradients.screen} style={styles.fill}>
      {/* Background decorations — 홈도 같은 세트를 쓴다 */}
      <StarfieldDeco />

      <ScrollView
        ref={scrollRef}
        onTouchStart={({ nativeEvent }) => {
          multiTouchRef.current = nativeEvent.touches.length > 1;
        }}
        contentContainerStyle={[
          styles.content,
          { paddingBottom: 40 },
        ]}
        showsVerticalScrollIndicator={false}
        bounces={false}
        style={styles.scroll}
      >
        {/* Header */}
        <FinalHeader
          // 방송 선택 진입점은 최신 main과 동일하게 숨긴다.
          title="ohaasa"
          subtitle={!horoscope || isToday ? COPY.headerToday : COPY.headerPast}
          onSharePress={horoscope ? share : undefined}
          sharing={sharing}
          onSavePress={horoscope ? saveImage : undefined}
          saving={saving}
        />

        {/* DatePill */}
        <View style={styles.pillWrap}>
          <DatePill
            dateText={broadcastDate ?? ''}
            onPress={() => setDateSheetVisible(true)}
          />
        </View>

        {refreshFailed && (
          <Pressable accessibilityRole="button" onPress={retry} style={{ paddingVertical: 14 }}>
            <Text style={styles.errorText}>다시 불러오기</Text>
          </Pressable>
        )}
        {loading ? (
          <View style={styles.loadingBox}>
            <ActivityIndicator color={colors.apricotDark} size="large" />
          </View>
        ) : error ? (
          <View style={styles.emptyWrap}>
            <Text style={styles.errorText}>{error}</Text>
            <Pressable accessibilityRole="button" onPress={retry} style={{ padding: 16 }}>
              <Text style={{ color: colors.apricotDark, fontWeight: '700' }}>다시 불러오기</Text>
            </Pressable>
          </View>
        ) : zodiac && horoscope ? (
          <>
            <ZodiacHeroCircle zodiac={zodiac} rankPillText={rankPillText} />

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

            <View style={styles.rankings}>
              <Text style={styles.sectionTitle}>
                {isToday ? '오늘의 전체 순위' : '그날의 전체 순위'}
              </Text>
              {horoscopes.map((horoscope) => (
                <RankingRow
                  horoscope={horoscope}
                  isMine={horoscope.zodiac_sign === zodiacSign}
                  key={horoscope.zodiac_sign}
                  onPress={() => {
                    if (navigatingRef.current || multiTouchRef.current) return;
                    navigatingRef.current = true;
                    router.push({
                      pathname: '/zodiac/[sign]',
                      params: {
                        sign: horoscope.zodiac_sign,
                        ...(selectedDate ? { date: selectedDate } : {}),
                      },
                    });
                  }}
                />
              ))}
            </View>
          </>
        ) : (
          <View style={styles.emptyWrap}>
            <Text style={styles.emptyText}>{emptyText}</Text>
          </View>
        )}
      </ScrollView>

      {/* 오프스크린 캡처용 ShareCard */}
      {zodiac && horoscope && (
        <View style={styles.offscreen} pointerEvents="none" collapsable={false}>
          <ShareCard ref={cardRef} horoscope={horoscope} zodiac={zodiac} />
        </View>
      )}

      <Toast {...toastProps} />

      <PushPermissionSheet
        visible={pushSheetVisible}
        onAccept={handlePushAccept}
        onDecline={handlePushDecline}
      />

      <MediaDeniedSheet
        visible={mediaDeniedSheetVisible}
        onClose={closeMediaDeniedSheet}
        onOpenSettings={() => {
          Linking.openSettings();
          closeMediaDeniedSheet();
        }}
      />

      <HoroscopeDateSheet
        visible={dateSheetVisible}
        onClose={() => setDateSheetVisible(false)}
        selectedDate={selectedDate}
        onSelect={setSelectedDate}
      />
    </LinearGradient>
  );
}

// ─── Styles ───────────────────────────────────────────────────

const styles = StyleSheet.create({
  rankings: {
    marginTop: spacing.xxl,
    paddingHorizontal: 18,
    gap: 7,
  },
  sectionTitle: {
    paddingHorizontal: 10,
    fontSize: 18,
    lineHeight: 24,
    fontFamily: 'NotoSansKR_400Regular',
    includeFontPadding: false,
    color: colors.textMid,
    paddingTop: 6,
    paddingBottom: 6,
  },
  fill: {
    flex: 1,
    overflow: 'hidden',
  },
  scroll: {
    flex: 1,
    width: '100%',
    maxWidth: layout.maxContentWidth,
    alignSelf: 'center',
  },
  content: {},

  pillWrap: {
    marginTop: 12,
    marginHorizontal: 28,
  },
  loadingBox: {
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 300,
    marginTop: 28,
  },

  fortuneCard: {
    marginHorizontal: 24,
    marginTop: 24,
  },

  infoGrid: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 12,
    marginHorizontal: 24,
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
    color: colors.apricotDark,
    fontSize: 13,
    textAlign: 'center',
  },
  offscreen: {
    position: 'absolute',
    left: -9999,
    top: 0,
  },
});
