import { useHoroscopeSources } from '@ohaasa/shared/hooks/useHoroscopeSources';
import FontAwesome5 from '@expo/vector-icons/FontAwesome5';
import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { BottomSheet } from '@/src/components/common/BottomSheet';
import { ConfirmDialog } from '@/src/components/common/ConfirmDialog';
import { colors, radius, spacing } from '@/src/constants/design';
import { ZODIAC_MAP } from '@ohaasa/shared/constants/zodiac';
import type { DailyReview } from '@ohaasa/shared/lib/dailyReviews';
import {
  canEditAnswer,
  deleteQuestionAnswer,
  type QuestionAnswer,
} from '@ohaasa/shared/lib/questionAnswers';
import { getOrCreateDeviceId } from '@ohaasa/shared/lib/storage';
import { deletePublicAnswer } from '@ohaasa/shared/lib/supabase';

interface ReviewDetailSheetProps {
  visible: boolean;
  date: string | null;
  todayStr: string;
  review: DailyReview | null;
  answer?: QuestionAnswer | null;
  onAnswerChanged?: () => void;
  onClose: () => void;
}

function formatDate(dateStr: string): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dow = ['일', '월', '화', '수', '목', '금', '토'][
    new Date(y, m - 1, d).getDay()
  ];
  return `${y}년 ${m}월 ${d}일 (${dow})`;
}

export function ReviewDetailSheet({
  visible,
  date,
  todayStr,
  review,
  answer = null,
  onAnswerChanged,
  onClose,
}: ReviewDetailSheetProps) {
  const [deleteDialogVisible, setDeleteDialogVisible] = useState(false);

  // 아직 오지 않은 날은 남길 기록이 없다.
  const isFuture = date !== null && date > todayStr;

  const answerEditable = answer !== null && canEditAnswer(answer);

  function handleEdit() {
    if (!date) return;
    onClose();
    router.push({ pathname: '/daily-review', params: { date } });
  }

  function handleEditAnswer() {
    if (!date) return;
    onClose();
    router.push({
      pathname: '/daily-question',
      params: { date, mode: 'edit' },
    });
  }

  async function handleDeleteAnswer() {
    if (!date || !answer) return;
    await deleteQuestionAnswer(date);
    if (answer.visibility === 'public') {
      const deviceId = await getOrCreateDeviceId();
      await deletePublicAnswer(date, deviceId);
    }
    onAnswerChanged?.();
    onClose();
  }

  function confirmDeleteAnswer() {
    setDeleteDialogVisible(false);
    void handleDeleteAnswer();
  }

  const { labelFor } = useHoroscopeSources(!!review?.horoscopeSource && !review.sourceLabel);
  const zodiac = review ? ZODIAC_MAP[review.zodiacSign] : null;

  return (
    <>
      <BottomSheet visible={visible} onClose={onClose}>
        {date && (
          <ScrollView showsVerticalScrollIndicator={false} bounces={false}>
            <View style={styles.content}>
              <Text style={styles.dateLabel}>{formatDate(date)}</Text>

              {answer && (
                <View style={styles.questionBlock}>
                  <View style={styles.metaRow}>
                    <View style={styles.chip}>
                      <Text style={styles.chipText}>오늘의 질문</Text>
                    </View>
                  </View>

                  <Text style={styles.questionText}>{answer.questionText}</Text>

                  <View style={styles.noteBox}>
                    <Text style={styles.noteText}>{answer.body}</Text>
                  </View>

                  {!answerEditable && (
                    <Text style={styles.answerLockedText}>
                      공개한 답변은 올린 날에만 수정할 수 있어요
                    </Text>
                  )}

                  <View style={styles.answerActionsRow}>
                    {answerEditable && (
                      <Pressable
                        onPress={handleEditAnswer}
                        style={({ pressed }) => [
                          styles.smallBtn,
                          pressed && { opacity: 0.72 },
                        ]}
                      >
                        <Text style={styles.smallBtnText}>수정하기</Text>
                      </Pressable>
                    )}
                    <Pressable
                      onPress={() => setDeleteDialogVisible(true)}
                      style={({ pressed }) => [
                        styles.smallBtn,
                        pressed && { opacity: 0.72 },
                      ]}
                    >
                      <Text
                        style={[styles.smallBtnText, styles.smallBtnDangerText]}
                      >
                        삭제하기
                      </Text>
                    </Pressable>
                  </View>
                </View>
              )}

              {review ? (
                <>
                  <View style={styles.metaRow}>
                    {zodiac && (
                      <View style={styles.chip}>
                        <Text style={styles.chipText}>{zodiac.ko}</Text>
                      </View>
                    )}
                    {review.horoscopeRank != null && (
                      <View style={styles.chip}>
                        <Text style={styles.chipText}>
                          {review.horoscopeSource
                            ? `${review.sourceLabel || labelFor(review.horoscopeSource)} `
                            : '운세 '}
                          {review.horoscopeRank}위
                        </Text>
                      </View>
                    )}
                  </View>

                  <View style={styles.starsRow}>
                    {[1, 2, 3, 4, 5].map((n) => (
                      <FontAwesome5
                        key={n}
                        name="star"
                        size={22}
                        solid={n <= review.rating}
                        color={
                          n <= review.rating
                            ? colors.yellow
                            : 'rgba(156,139,120,0.2)'
                        }
                      />
                    ))}
                  </View>

                  {review.memorableItems.length > 0 && (
                    <View style={styles.chipsRow}>
                      {review.memorableItems.map((item) => (
                        <View
                          key={item}
                          style={[styles.chip, styles.chipActive]}
                        >
                          <Text
                            style={[styles.chipText, styles.chipTextActive]}
                          >
                            {item}
                          </Text>
                        </View>
                      ))}
                    </View>
                  )}

                  {review.note.trim().length > 0 && (
                    <View style={styles.noteBox}>
                      <Text style={styles.noteText}>{review.note.trim()}</Text>
                    </View>
                  )}

                  <Pressable
                    onPress={handleEdit}
                    style={({ pressed }) => [
                      styles.editBtn,
                      pressed && { opacity: 0.72 },
                    ]}
                  >
                    <Text style={styles.editBtnText}>수정하기</Text>
                  </Pressable>
                </>
              ) : (
                <View style={styles.emptyWrap}>
                  {!answer && (
                    <Text style={styles.emptyText}>
                      {isFuture
                        ? '아직 오지 않은 날이에요'
                        : '이날 남긴 운세 리뷰가 없어요'}
                    </Text>
                  )}
                  {!isFuture && (
                    <Pressable
                      onPress={handleEdit}
                      style={({ pressed }) => [
                        styles.editBtn,
                        styles.editBtnStretch,
                        pressed && { opacity: 0.72 },
                      ]}
                    >
                      <Text style={styles.editBtnText}>리뷰 남기기</Text>
                    </Pressable>
                  )}
                </View>
              )}
            </View>
          </ScrollView>
        )}
      </BottomSheet>

      <ConfirmDialog
        visible={deleteDialogVisible}
        title="답변을 삭제할까요?"
        description="삭제한 답변은 되돌릴 수 없어요."
        confirmLabel="삭제"
        onCancel={() => setDeleteDialogVisible(false)}
        onConfirm={confirmDeleteAnswer}
      />
    </>
  );
}

const styles = StyleSheet.create({
  content: {
    gap: spacing.lg,
    paddingBottom: spacing.sm,
  },
  dateLabel: {
    fontSize: 16,
    fontFamily: 'NotoSansKR_600SemiBold',
    color: colors.text,
    lineHeight: 24,
  },
  questionBlock: {
    gap: spacing.md,
    paddingBottom: spacing.md,
    borderBottomWidth: 1,
    borderBottomColor: colors.cream3,
  },
  questionText: {
    fontSize: 14,
    fontFamily: 'NotoSansKR_500Medium',
    color: colors.text,
    lineHeight: 21,
  },
  answerActionsRow: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: spacing.sm,
  },
  answerLockedText: {
    fontSize: 12,
    fontFamily: 'NotoSansKR_300Light',
    color: colors.textSoft,
    lineHeight: 18,
  },
  // 답변 수정/삭제는 보조 액션이다 — 가로를 채우면 하단 primary 버튼과 위계가 뒤엉킨다.
  smallBtn: {
    paddingVertical: 7,
    paddingHorizontal: 14,
    borderRadius: radius.pill,
    borderWidth: 1.5,
    borderColor: colors.cream3,
    backgroundColor: colors.cardSolid,
    alignItems: 'center',
  },
  smallBtnText: {
    fontSize: 12,
    fontFamily: 'NotoSansKR_500Medium',
    color: colors.textMid,
    lineHeight: 18,
  },
  smallBtnDangerText: {
    color: colors.trendDown,
  },
  metaRow: {
    flexDirection: 'row',
    gap: spacing.sm,
    flexWrap: 'wrap',
  },
  starsRow: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  chipsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  chip: {
    paddingHorizontal: spacing.md,
    paddingVertical: 6,
    borderRadius: radius.pill,
    borderWidth: 1.5,
    borderColor: colors.cream3,
    backgroundColor: colors.cardSolid,
  },
  chipActive: {
    backgroundColor: 'rgba(240,184,154,0.18)',
    borderColor: colors.apricot,
  },
  chipText: {
    fontSize: 12,
    fontFamily: 'NotoSansKR_400Regular',
    color: colors.textSoft,
    lineHeight: 18,
  },
  chipTextActive: {
    fontFamily: 'NotoSansKR_500Medium',
    color: colors.apricotDark,
  },
  noteBox: {
    backgroundColor: colors.cream2,
    borderRadius: radius.md,
    padding: spacing.lg,
  },
  noteText: {
    fontSize: 14,
    fontFamily: 'NotoSansKR_300Light',
    color: colors.textMid,
    lineHeight: 22,
  },
  editBtn: {
    backgroundColor: colors.apricotDark,
    paddingVertical: 14,
    borderRadius: 14,
    alignItems: 'center',
  },
  // emptyWrap은 안내 문구를 가운데 정렬하므로 버튼만 따로 가로를 채운다.
  editBtnStretch: {
    alignSelf: 'stretch',
  },
  editBtnText: {
    fontSize: 15,
    fontFamily: 'NotoSansKR_500Medium',
    color: '#FFFDF5',
    lineHeight: 22,
  },
  // 위쪽은 content의 gap(16)에 paddingTop이 더해지므로, 아래(gap)와 합을 맞춰 24:24로 둔다.
  emptyWrap: {
    paddingTop: spacing.sm,
    alignItems: 'center',
    gap: 24,
    alignSelf: 'stretch',
  },
  emptyText: {
    fontSize: 14,
    fontFamily: 'NotoSansKR_300Light',
    color: colors.textSoft,
    lineHeight: 22,
  },
});
