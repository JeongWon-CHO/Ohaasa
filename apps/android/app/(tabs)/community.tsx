import { LinearGradient } from "expo-linear-gradient";
import { ActivityIndicator, Pressable, StyleSheet, Text } from "react-native";

import { DailyQuestionView } from "@/src/components/daily-question/DailyQuestionView";
import { colors, gradients } from "@/src/constants/design";
import { useCommunityDate } from "@ohaasa/shared/hooks/useCommunityDate";

export default function CommunityScreen() {
  const { date, setDraftDate, loading, retry } = useCommunityDate();

  if (!date) {
    return (
      <LinearGradient colors={gradients.screen} style={styles.loading}>
        {loading ? (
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
