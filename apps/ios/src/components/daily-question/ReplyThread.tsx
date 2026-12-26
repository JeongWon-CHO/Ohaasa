import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { ReplyComposer } from '@/src/components/daily-question/ReplyComposer';
import { ReplyItem } from '@/src/components/daily-question/ReplyItem';
import { colors, radius, spacing } from '@/src/constants/design';
import { canEditByCreatedAt } from '@ohaasa/shared/lib/questionAnswers';
import type { ReplyEdit } from '@ohaasa/shared/hooks/useReplyDrafts';
import type { PublicReply } from '@ohaasa/shared/lib/supabase';

interface ReplyThreadProps {
  registerDraft: () => () => void;
  /** 화면이 보관한 새 답글 초안. 스레드가 접혔다 펴져도 이어 쓸 수 있게 한다. */
  draft: string;
  onChangeDraft: (body: string) => void;
  /** 화면이 보관한 수정 상태. 접었다 펴도 수정 모드와 본문이 이어진다. */
  edit: ReplyEdit | null;
  onStartEdit: (reply: PublicReply) => void;
  onChangeEdit: (body: string) => void;
  onEndEdit: () => void;
  replies: PublicReply[];
  likedReplyIds: Set<string>;
  /** 이 답변에 남긴 내 답글 id. 자동 숨김돼 replies에 없을 수도 있다. */
  myReplyId: string | null;
  /** 구버전 Android의 null 렌더링 크래시를 피하기 위한 임시 작성 제한. */
  canWrite: boolean;
  onToggleLike: (replyId: string) => void;
  onOpenModeration: (reply: PublicReply) => void;
  /** replyId가 null이면 새 답글, 있으면 그 답글 수정. 둘을 구분해야 새 답글이 기존 답글을 덮어쓰지 않는다. */
  onSave: (body: string, replyId: string | null) => Promise<boolean>;
  /** 확인 다이얼로그는 화면 루트에서 띄운다 (BottomSheet 위 Modal 중첩 금지 규칙). */
  onRequestDelete: (replyId: string) => void;
  onComposerFocusBottom?: (bottomInWindow: number) => void;
}

export function ReplyThread({
  registerDraft,
  draft,
  onChangeDraft,
  edit,
  onStartEdit,
  onChangeEdit,
  onEndEdit,
  replies,
  likedReplyIds,
  myReplyId,
  canWrite,
  onToggleLike,
  onOpenModeration,
  onSave,
  onRequestDelete,
  onComposerFocusBottom,
}: ReplyThreadProps) {
  const [submitting, setSubmitting] = useState(false);
  // 내 답글이 신고 임계값에 걸려 서버에서 숨겨진 상태. 작성창은 열어주지 않고(우회 작성 방지)
  // 삭제 경로만 남긴다 — 없으면 본인이 자기 글을 내릴 방법이 사라진다.
  // 지우면 이 답변에 작성창이 다시 열리고 새 답글은 신고 0건부터 센다(의도된 동작 → notes/community.md).
  const myReplyHidden =
    myReplyId !== null && !replies.some((r) => r.id === myReplyId);

  // 보관해 둔 수정이 더는 유효하지 않으면 버린다 — 남겨두면 보이지 않는 초안이 방송일을 붙잡는다.
  // 목록에 답글이 잠깐 없는 것(새로고침 중)만으로는 버리지 않는다. 숨김 판정은 같은 조회 결과끼리 비교한 값이다.
  const activeEdit =
    edit !== null &&
    canWrite &&
    !myReplyHidden &&
    canEditByCreatedAt(edit.createdAt)
      ? edit
      : null;
  const staleEdit = edit !== null && activeEdit === null;
  useEffect(() => {
    if (staleEdit) onEndEdit();
  }, [staleEdit, onEndEdit]);
  const editingReplyId = activeEdit?.replyId ?? null;
  // 내 답글이 이미 목록에 있으면 거기 수정·삭제 아이콘이 있으므로 작성창을 또 띄우지 않는다.
  const showComposer = myReplyId === null || editingReplyId !== null;

  async function handleSubmit(body: string) {
    setSubmitting(true);
    try {
      const ok = await onSave(body, editingReplyId);
      if (ok && editingReplyId !== null) onEndEdit();
      return ok;
    } catch {
      return false;
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <View style={styles.thread}>
      {replies.length === 0 ? (
        <Text style={styles.empty}>첫 답글을 남겨보세요</Text>
      ) : (
        <View style={styles.list}>
          {replies.map((reply) => (
            <ReplyItem
              key={reply.id}
              reply={reply}
              isMine={reply.id === myReplyId}
              liked={likedReplyIds.has(reply.id)}
              editable={
                canWrite &&
                reply.id === myReplyId &&
                canEditByCreatedAt(reply.created_at)
              }
              onToggleLike={() => onToggleLike(reply.id)}
              onOpenModeration={() => onOpenModeration(reply)}
              onEdit={() => onStartEdit(reply)}
              onDelete={() => onRequestDelete(reply.id)}
            />
          ))}
        </View>
      )}

      {myReplyHidden && (
        <View style={styles.hiddenNotice}>
          <Text style={styles.hiddenText}>
            신고가 누적되어 내 답글이 숨겨졌어요
          </Text>
          <Pressable
            onPress={() => onRequestDelete(myReplyId)}
            hitSlop={8}
            style={({ pressed }) => pressed && { opacity: 0.6 }}
            accessibilityRole="button"
          >
            <Text style={styles.hiddenAction}>삭제</Text>
          </Pressable>
        </View>
      )}

      {/* Android 1.8.0+ 보급 후 null 답글을 다시 허용할 때 이 분기를 제거한다. */}
      {!canWrite ? (
        <View style={styles.zodiacRequiredNotice}>
          <Text style={styles.zodiacRequiredText}>
            답글을 달려면 별자리를 설정해 주세요.
          </Text>
        </View>
      ) : (
        showComposer && (
          <ReplyComposer
            registerDraft={registerDraft}
            // 신규 작성 ↔ 수정을 오갈 때 초기값을 다시 넣으려면 리마운트가 필요하다.
            key={editingReplyId ?? 'new'}
            initialBody={activeEdit?.body ?? draft}
            // 수정 본문과 새 답글 초안은 따로 보관한다.
            onChangeBody={activeEdit ? onChangeEdit : onChangeDraft}
            editing={editingReplyId !== null}
            submitting={submitting}
            onSubmit={handleSubmit}
            onCancelEdit={onEndEdit}
            onFocusBottom={onComposerFocusBottom}
          />
        )
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  thread: {
    gap: spacing.md,
  },
  list: {
    gap: spacing.md,
  },
  empty: {
    fontSize: 11,
    fontFamily: 'NotoSansKR_300Light',
    color: colors.textSoft,
    lineHeight: 17,
  },
  zodiacRequiredNotice: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.sm,
    backgroundColor: colors.cream,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
  },
  zodiacRequiredText: {
    fontSize: 12,
    fontFamily: 'NotoSansKR_400Regular',
    color: colors.textSoft,
    lineHeight: 18,
    textAlign: 'center',
  },
  hiddenNotice: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  hiddenText: {
    flex: 1,
    fontSize: 11,
    fontFamily: 'NotoSansKR_300Light',
    color: colors.textSoft,
    lineHeight: 17,
  },
  hiddenAction: {
    fontSize: 11,
    fontFamily: 'NotoSansKR_500Medium',
    color: colors.trendDown,
    lineHeight: 17,
  },
});
