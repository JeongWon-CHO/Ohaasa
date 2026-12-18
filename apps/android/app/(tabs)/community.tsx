import { LinearGradient } from "expo-linear-gradient";
import { useState } from "react";
import { resolveLatestDate } from "@ohaasa/shared/lib/latestBroadcast";
import { ActivityIndicator, Pressable, StyleSheet, Text } from "react-native";

import { DailyQuestionView } from "@/src/components/daily-question/DailyQuestionView";
import { colors, gradients } from "@/src/constants/design";
import { useHoroscopeDateContext } from "@ohaasa/shared/context/HoroscopeDateContext";

/**
 * 커뮤니티 탭 — 오늘(방송일)의 질문.
 *
 * 날짜를 로컬 "오늘"이 아니라 `latestDate`(오하아사 방송일)로 넘긴다.
 * `question_answers`가 `unique(question_date, device_id)`라, 크롤러가 늦거나
 * KST 05:59 이전인 시간대에 로컬 날짜로 쓰기 시작하면 안드로이드 v1과 **다른 키**에
 * 저장돼 같은 날 피드가 조용히 둘로 쪼개진다.
 *
 * 지난 날짜 수정은 이 탭이 아니라 스택 라우트(`daily-question.tsx`)가 맡는다.
 */
export default function CommunityScreen() {
  const { latestDate, latestDateLoading } = useHoroscopeDateContext();

  const [retryDate, setRetryDate] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [draftDate, setDraftDate] = useState<string | null>(null);
  const date = draftDate ?? latestDate ?? retryDate;

  async function retry() {
    setRetrying(true);
    try {
      setRetryDate(await resolveLatestDate());
    } catch {
      setRetryDate(null);
    } finally {
      setRetrying(false);
    }
  }

  if (!date) {
    return (
      <LinearGradient colors={gradients.screen} style={styles.loading}>
        {latestDateLoading || retrying ? (
          <ActivityIndicator color={colors.apricotDark} />
        ) : (
          <>
            <Text style={{ color: colors.text }}>오늘의 질문을 불러오지 못했어요.</Text>
            <Pressable accessibilityRole="button" onPress={retry} style={{ padding: 16 }}>
              <Text style={{ color: colors.apricotDark }}>다시 시도</Text>
            </Pressable>
          </>
        )}
      </LinearGradient>
    );
  }

  // 작성 중에는 원래 질문에 저장하고, 저장 또는 취소 후 최신 방송일로 전환한다.
  return (
    <DailyQuestionView key={date} date={date} chrome="tab" onDraftDateChange={setDraftDate} />
  );
}

const styles = StyleSheet.create({
  loading: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },
});
