import {
  getDailyReview,
  type DailyReview,
} from '@ohaasa/shared/lib/dailyReviews';
import { useHoroscopeDateContext } from '@ohaasa/shared/context/HoroscopeDateContext';
import { useAllHoroscopes } from '@ohaasa/shared/hooks/useHoroscope';
import { useZodiac } from '@ohaasa/shared/hooks/useZodiac';
import Feather from "@expo/vector-icons/Feather";
import { router, useFocusEffect } from "expo-router";
import { useCallback, useState } from "react";
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
} from "react-native";

import { ResponsiveContainer } from "@/src/components/common/ResponsiveContainer";
import { ScreenBackground } from "@/src/components/final/ScreenBackground";
import { DailyPrompt } from "@/src/components/journal/DailyPrompt";
import { FinalHeader } from "@/src/components/final/FinalHeader";
import { MonthCalendar } from "@/src/components/journal/MonthCalendar";
import { colors, layout, radius, spacing } from "@/src/constants/design";
import { useMonthJournals } from "@/src/hooks/useMonthJournals";
import { toDateString, toYearMonth } from "@/src/lib/dateKeys";

/** 일기 탭은 달력에서 날짜를 고르고 하루를 기록하는 자리다. */
export default function JournalScreen() {
  const { width } = useWindowDimensions();

  const today = toDateString(new Date());
  const [yearMonth, setYearMonth] = useState(() => toYearMonth(new Date()));
  const { journals, refresh } = useMonthJournals(yearMonth);
  // 새로고침 횟수. 탭이 살아 있는 동안만 유지되면 충분해서 저장하지 않는다.
  const [promptOffset, setPromptOffset] = useState(0);

  // 일기를 쓰고 돌아오면 달력에 바로 반영돼야 한다. 홈 탭은 언마운트되지 않으므로
  // 마운트 시점의 조회만으로는 갱신되지 않는다.
  useFocusEffect(
    useCallback(() => {
      refresh();
    }, [refresh]),
  );

  const { zodiacSign } = useZodiac();
  const { selectedDate } = useHoroscopeDateContext();
  const { horoscopes } = useAllHoroscopes({ date: selectedDate });
  const reviewDate = horoscopes.find((h) => h.zodiac_sign === zodiacSign)?.date;
  const [currentReview, setCurrentReview] = useState<DailyReview | null>(null);

  useFocusEffect(
    useCallback(() => {
      setCurrentReview(null);
      if (!reviewDate || !zodiacSign) return;
      let active = true;
      getDailyReview(reviewDate, zodiacSign).then((review) => {
        if (active) setCurrentReview(review);
      }).catch(() => {});
      return () => { active = false; };
    }, [reviewDate, zodiacSign]),
  );

  const outerWidth = Math.min(width, layout.maxContentWidth) - spacing.lg * 2;
  const wroteToday = journals.has(today);

  return (
    <ScreenBackground deco="starfield">
      <ResponsiveContainer>
        <FinalHeader
          subtitle="일기"
          rightSlot={
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="그림일기 모아보기"
              onPress={() => router.push('/archive')}
              style={styles.archiveButton}
            >
              <Feather name="grid" size={18} color={colors.apricotDark} />
              <Text style={styles.archiveLabel}>모아보기</Text>
            </Pressable>
          }
        />
        <ScrollView
          style={styles.scroll}
          alwaysBounceVertical={false}
          contentContainerStyle={[
            styles.content,
            // 상단 안전영역은 FinalHeader가, 바닥은 탭바가 차지하는 레이아웃 공간이 이미 처리한다.
            { paddingBottom: spacing.xl },
          ]}
        >
          <MonthCalendar
            yearMonth={yearMonth}
            journals={journals}
            width={outerWidth}
            today={today}
            onChangeMonth={setYearMonth}
            onPressDay={(date, journal) => {
              // 기록이 있으면 읽기 화면으로, 없으면 그 날짜로 바로 쓰러 간다.
              // 단 미래 날짜는 쓸 수 없다 — 달력이 거짓말을 하게 된다.
              if (journal)
                router.push({ pathname: "/journal-view", params: { date } });
              else if (date <= today) {
                router.push({ pathname: "/journal-write", params: { date } });
              }
            }}
          />

          {/* 질문과 버튼은 한 덩어리다 — 질문을 읽고 바로 누르는 흐름.
              이미 오늘을 남겼으면 질문은 그대로 두되 새로고침만 없앤다. */}
          <DailyPrompt
            date={today}
            offset={promptOffset}
            onShuffle={
              wroteToday ? undefined : () => setPromptOffset((n) => n + 1)
            }
          />

          <Pressable
            onPress={() =>
              router.push(
                wroteToday
                  ? { pathname: "/journal-view", params: { date: today } }
                  : { pathname: "/journal-write", params: { date: today } },
              )
            }
            style={styles.writeBtn}
          >
            <Text style={styles.writeText}>
              {wroteToday ? "오늘 일기 다시 보기" : "오늘 일기 쓰기"}
            </Text>
          </Pressable>
          {reviewDate && (
            <Pressable
              accessibilityRole="button"
              onPress={() =>
                router.push({
                  pathname: "/daily-review",
                  params: { date: reviewDate },
                })
              }
              style={({ pressed }) => [
                styles.reviewButton,
                pressed && styles.reviewPressed,
              ]}
            >
              <Feather
                name={currentReview ? "check" : "moon"}
                size={14}
                color={colors.textMid}
              />
              <Text style={styles.reviewLabel}>
                {reviewDate !== today ? reviewDate + " " : currentReview ? "" : "오늘의 "}
                {currentReview ? "운세 리뷰 완료" : "운세 리뷰"}
              </Text>
              <Feather name="chevron-right" size={14} color={colors.textMid} />
            </Pressable>
          )}
        </ScrollView>
      </ResponsiveContainer>
    </ScreenBackground>
  );
}

const styles = StyleSheet.create({
  reviewButton: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    minHeight: 44,
    paddingHorizontal: spacing.md,
  },
  reviewPressed: {
    opacity: 0.6,
  },
  reviewLabel: {
    fontSize: 13,
    fontFamily: "NotoSansKR_400Regular",
    color: colors.textMid,
  },
  archiveButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    minHeight: 44,
    paddingLeft: spacing.sm,
    // 헤더(28)와 달력(16)의 여백 차이를 보정해 글자 오른쪽 끝을 맞춘다.
    marginRight: spacing.lg - layout.headerPaddingH,
  },
  archiveLabel: {
    fontSize: 13,
    fontFamily: 'NotoSansKR_500Medium',
    color: colors.apricotDark,
  },
  scroll: {
    flex: 1,
    marginTop: spacing.xxl,
  },
  content: {
    paddingHorizontal: spacing.lg,
    alignItems: "center",
    gap: spacing.xxl,
  },
  // 화면 폭을 꽉 채우면 '섹션-섹션-바' 리듬이 되어 답답하다.
  // 글자 길이에 맞춰 줄이고 가운데에 띄운다.
  writeBtn: {
    alignSelf: "center",
    marginTop: spacing.xl,
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.xxxl,
    borderRadius: radius.pill,
    alignItems: "center",
    backgroundColor: colors.action,
  },
  writeText: {
    fontSize: 14,
    fontFamily: "NotoSansKR_400Regular",
    color: colors.actionText,
  },
});
