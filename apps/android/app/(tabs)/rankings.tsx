import { isTodayHoroscope } from '@ohaasa/shared/lib/horoscopeDate';
import { useCallback, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { LinearGradient } from 'expo-linear-gradient';

import { DatePill } from '@/src/components/final/DatePill';
import { FinalHeader } from '@/src/components/final/FinalHeader';
import { HoroscopeDateSheet } from '@/src/components/HoroscopeDateSheet';
import { RankingRow } from '@/src/components/final/RankingRow';
import {
  CircleDeco,
  MoonDeco,
  StarDeco,
} from '@/src/components/final/ScreenDeco';
import { ResponsiveContainer } from '@/src/components/common/ResponsiveContainer';
import { useHoroscopeDateContext } from '@ohaasa/shared/context/HoroscopeDateContext';
import { colors, gradients } from '@/src/constants/design';
import { useAllHoroscopes } from '@ohaasa/shared/hooks/useHoroscope';
import { useZodiac } from '@ohaasa/shared/hooks/useZodiac';

// ─── Screen ───────────────────────────────────────────────────

export default function RankingsScreen() {
  const { zodiacSign } = useZodiac();
  const { selectedDate, setSelectedDate } = useHoroscopeDateContext();
  const { horoscopes, broadcastDate, loading, error, refreshFailed, retry } =
    useAllHoroscopes({ date: selectedDate });
  const navigatingRef = useRef(false);
  const multiTouchRef = useRef(false);
  const scrollRef = useRef<ScrollView>(null);
  // 캐시(60초)가 지난 뒤 돌아오면 목록이 다시 그려지므로, 같은 방송일이면 보던 위치로 되돌린다.
  const lastScrollRef = useRef<{ date: string | null; y: number }>({
    date: null,
    y: 0,
  });
  const [dateSheetVisible, setDateSheetVisible] = useState(false);

  useFocusEffect(
    useCallback(() => {
      navigatingRef.current = false;
      multiTouchRef.current = false;
    }, []),
  );

  const sectionTitle = isTodayHoroscope(horoscopes[0]?.date)
    ? '오늘의 전체 순위'
    : '그날의 전체 순위';

  // 날짜에 데이터가 없을 때 문구
  const noDataText =
    selectedDate !== null && horoscopes.length === 0 && !loading
      ? '해당 날짜에 저장된 운세가 없어요.\n다른 날짜를 선택해 주세요.'
      : '방송 데이터가 없습니다.';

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
        {/* Header */}
        <FinalHeader subtitle="12개 별자리 운세 순위" />

        {/* DatePill */}
        <View style={styles.pillWrap}>
          <DatePill
            dateText={broadcastDate ?? ''}
            onPress={() => setDateSheetVisible(true)}
          />
        </View>

        {/* Section title */}
        <View style={styles.titleWrap}>
          {horoscopes.length > 0 && (
            <Text style={styles.sectionTitle}>{sectionTitle}</Text>
          )}
        </View>

        {refreshFailed && (
          <Pressable
            accessibilityRole="button"
            onPress={retry}
            style={styles.refreshButton}
          >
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
            <Pressable
              accessibilityRole="button"
              onPress={retry}
              style={styles.retryButton}
            >
              <Text style={styles.retryText}>다시 불러오기</Text>
            </Pressable>
          </View>
        ) : horoscopes.length === 0 ? (
          <View style={styles.emptyWrap}>
            <Text style={styles.emptyText}>{noDataText}</Text>
          </View>
        ) : (
          <ScrollView
            key={horoscopes[0].date}
            ref={scrollRef}
            onScroll={(event) => {
              lastScrollRef.current = {
                date: horoscopes[0].date,
                y: event.nativeEvent.contentOffset.y,
              };
            }}
            scrollEventThrottle={16}
            onContentSizeChange={() => {
              const { date, y } = lastScrollRef.current;
              if (date === horoscopes[0].date && y > 0) {
                scrollRef.current?.scrollTo({ y, animated: false });
              }
            }}
            onTouchStart={(event) => {
              multiTouchRef.current = event.nativeEvent.touches.length > 1;
            }}
            contentContainerStyle={styles.list}
            showsVerticalScrollIndicator={false}
            style={styles.scroll}
          >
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
          </ScrollView>
        )}
      </ResponsiveContainer>

      <HoroscopeDateSheet
        visible={dateSheetVisible}
        onClose={() => setDateSheetVisible(false)}
        selectedDate={selectedDate}
        onSelect={setSelectedDate}
      />
    </LinearGradient>
  );
}

const styles = StyleSheet.create({
  fill: {
    flex: 1,
    overflow: 'hidden',
  },
  pillWrap: {
    marginTop: 12,
    marginHorizontal: 28,
    zIndex: 1,
  },
  titleWrap: {
    marginTop: 10,
    marginHorizontal: 28,
    minHeight: 36,
    zIndex: 1,
  },
  sectionTitle: {
    fontSize: 18,
    lineHeight: 24,
    fontFamily: 'NotoSansKR_400Regular',
    includeFontPadding: false,
    color: colors.text,
    paddingTop: 6,
    paddingBottom: 6,
  },
  loadingBox: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyWrap: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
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
  refreshButton: {
    paddingVertical: 14,
  },
  retryButton: {
    padding: 16,
  },
  retryText: {
    color: colors.apricotDark,
    fontWeight: '700',
  },
  scroll: {
    flex: 1,
    zIndex: 1,
  },
  list: {
    paddingHorizontal: 18,
    paddingTop: 12,
    paddingBottom: 64,
    gap: 7,
  },
});
