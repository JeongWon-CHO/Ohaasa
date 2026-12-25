import { useCommunityDraftDate } from '@ohaasa/shared/hooks/useCommunityDraftDate';
import { useReplyDrafts } from '@ohaasa/shared/hooks/useReplyDrafts';
import { router } from 'expo-router';
import { LinearGradient } from 'expo-linear-gradient';
import {
  ActivityIndicator,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TouchableWithoutFeedback,
  View,
  useWindowDimensions,
} from 'react-native';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { FinalHeader } from '@/src/components/final/FinalHeader';
import { AnswerCard } from '@/src/components/daily-question/AnswerCard';
import { AnswerFeedTabs } from '@/src/components/daily-question/AnswerFeedTabs';
import { AnswerModerationSheet } from '@/src/components/daily-question/AnswerModerationSheet';
import { AnswerSortToggle } from '@/src/components/daily-question/AnswerSortToggle';
import { MyAnswerCard } from '@/src/components/daily-question/MyAnswerCard';
import { QuestionAnswerForm } from '@/src/components/daily-question/QuestionAnswerForm';
import { ReplyThread } from '@/src/components/daily-question/ReplyThread';
import { ZodiacFilterSheet } from '@/src/components/daily-question/ZodiacFilterSheet';
import { ConfirmDialog } from '@/src/components/common/ConfirmDialog';
import { ResponsiveContainer } from '@/src/components/common/ResponsiveContainer';
import { Toast } from '@/src/components/common/Toast';
import { getQuestionByDate } from '@ohaasa/shared/constants/dailyQuestions';
import { colors, gradients, spacing } from '@/src/constants/design';
import type { ZodiacSign } from '@ohaasa/shared/constants/zodiac';
import {
  useAnswerFeed,
  type AnswerFeedScope,
  type AnswerFeedSort,
  type AnswerFeedTab,
} from '@ohaasa/shared/hooks/useAnswerFeed';
import {
  useAnswerReplies,
  type SaveReplyOutcome,
} from '@/src/hooks/useAnswerReplies';
import { useNewReplyBadge } from '@/src/hooks/useNewReplyBadge';
import { useQuestionAnswerForm } from '@/src/hooks/useQuestionAnswerForm';
import { useToast } from '@ohaasa/shared/hooks/useToast';
import { useZodiac } from '@ohaasa/shared/hooks/useZodiac';
import { CONTENT_FILTER_MESSAGE, containsObjectionableContent } from '@ohaasa/shared/lib/contentFilter';
import { queueCommunityBlock, flushCommunityBlocks } from '@/src/lib/communityBlockQueue';
import type { ReportReason } from '@ohaasa/shared/lib/moderation';
import { canEditByCreatedAt } from '@ohaasa/shared/lib/questionAnswers';
import { getOrCreateDeviceId } from '@ohaasa/shared/lib/storage';
import type { PublicReply } from '@ohaasa/shared/lib/supabase';

type Step = 'answer' | 'community';

/** repliesByAnswer.get()이 비었을 때 매 렌더 새 배열이 생기지 않게 고정 참조를 쓴다. */
const NO_REPLIES: PublicReply[] = [];

function todayLocalDate(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
    now.getDate(),
  ).padStart(2, '0')}`;
}

interface DailyQuestionViewProps {
  /**
   * YYYY-MM-DD. 오하아사 방송일(`horoscopes.date`)이다 — 로컬 "오늘"이 아니다.
   *
   * `question_answers`가 `unique(question_date, device_id)`라 이 값이 갈리면
   * 같은 날 글이 두 벌 생기고 서로 안 보인다. 안드로이드 v1이 방송일로 쓰고 있으므로
   * 커뮤니티 탭도 같은 기준(HoroscopeDateContext.latestDate)을 넘겨야 피드가 안 쪼개진다.
   */
  date?: string;
  onDraftDateChange?: (date: string | null) => void;
  /** 과거 글 수정 진입(기록 탭 "수정하기"). 저장하면 피드로 넘어가지 않고 화면을 닫는다. */
  editMode?: boolean;
  /**
   * 화면 껍데기. 탭에서는 뒤로 갈 곳이 없고, 바닥 안전영역은 탭바가 대신 먹는다.
   *
   * 탭바 높이를 따로 받지 않는다 — `tabBarStyle`에 `position: 'absolute'`가 없어서
   * 탭바는 레이아웃 공간을 차지하고 이 화면은 **이미 탭바 위에서 끝난다.**
   * 더하면 탭바 높이만큼 빈 띠가 한 겹 더 생긴다(→ `(tabs)/settings.tsx`의 같은 주석).
   */
  chrome?: 'stack' | 'tab';
}

/**
 * 오늘의 질문 — 작성 단계와 커뮤니티 피드를 한 화면에서 단계로 오간다.
 *
 * 화면이 아니라 컴포넌트인 이유: 진입 경로가 둘이다.
 *   - 커뮤니티 탭      `(tabs)/community.tsx` — 파라미터 없이 오늘(방송일)
 *   - 스택 라우트      `daily-question.tsx`   — date·mode 파라미터로 과거 글 수정
 * 탭은 언마운트되지 않아 파라미터 진입이 어긋나므로(아래 stepInitialized 가드에 막힌다)
 * 둘을 한 라우트로 합치지 않는다.
 *
 * 여기서 다루는 "질문"은 `dailyQuestions.ts`(글로 답하는 오하아사 질문)다.
 * 홈의 그림 질문(`drawingPrompts.ts`)과는 풀도 회전 로직도 별개이며 절대 섞지 않는다 —
 * 순서가 밀리면 안드로이드 v1 사용자가 보던 질문이 전부 달라진다.
 */
export function DailyQuestionView({
  date,
  onDraftDateChange,
  editMode = false,
  chrome = 'stack',
}: DailyQuestionViewProps) {
  const isTab = chrome === 'tab';
  const insets = useSafeAreaInsets();
  const { height: windowHeight } = useWindowDimensions();
  const scrollRef = useRef<ScrollView>(null);
  const scrollYRef = useRef(0);
  const [keyboardVisible, setKeyboardVisible] = useState(false);
  const [androidKeyboardHeight, setAndroidKeyboardHeight] = useState(0);
  // 답글 작성창을 키보드 위로 올릴 때 쓰는 높이. androidKeyboardHeight와 분리해 둔다 —
  // 저쪽은 KeyboardAvoidingView 대신 쓰는 안드로이드 전용 패딩이라 iOS 값을 넣으면 이중 패딩이 된다.
  const keyboardHeightRef = useRef(0);
  const [deleteDialogVisible, setDeleteDialogVisible] = useState(false);

  useEffect(() => {
    const showSub = Keyboard.addListener('keyboardDidShow', (e) => {
      if (Platform.OS === 'android')
        setAndroidKeyboardHeight(e.endCoordinates.height);
      keyboardHeightRef.current = e.endCoordinates.height;
      setKeyboardVisible(true);
    });
    const hideSub = Keyboard.addListener('keyboardDidHide', () => {
      if (Platform.OS === 'android') setAndroidKeyboardHeight(0);
      keyboardHeightRef.current = 0;
      setKeyboardVisible(false);
    });
    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, []);

  // date는 항상 호출부가 명시적으로 넘긴다 — 이 안에서 horoscope를 다시 조회해
  // 날짜를 재계산하면 레이스 컨디션으로 다른 날짜에 저장될 수 있다.
  // broadcastDate("2026년 4월 29일 (화) 오하아사")는 DatePill 표시 전용 포맷 문자열이라 여기선 쓰면 안 된다.
  const isEditMode = editMode;
  const { zodiacSign } = useZodiac();

  if (!date) {
    // 파라미터 유실·방송일 조회 실패 같은 예외 상황에서도 화면이 완전히 비어버리지 않게 한다.
    console.warn('[DailyQuestionView] date missing — falling back to today');
  }
  const questionDate = date ?? todayLocalDate();
  const questionText = getQuestionByDate(questionDate);

  const { form, setForm, hasDraft, save, remove, isSaving, existingAnswer, isLoaded } =
    useQuestionAnswerForm({
      date: questionDate,
      zodiacSign: zodiacSign ?? null,
      questionText,
    });

  const [step, setStep] = useState<Step>('answer');
  const [stepInitialized, setStepInitialized] = useState(false);
  const [returnToCommunity, setReturnToCommunity] = useState(false);

  // 답글 초안은 작성창이 아니라 화면이 들고 있는다 — 스레드를 접거나 피드를 새로 불러오면 작성창이 언마운트된다.
  const {
    drafts: replyDrafts,
    edits: replyEdits,
    setDraft: setReplyDraft,
    startEdit: startReplyEdit,
    changeEdit: changeReplyEdit,
    endEdit: endReplyEdit,
    endEditByReply,
    clearDraft: clearReplyDraft,
    clearByAuthor: clearReplyDraftsByAuthor,
    hasDrafts: hasReplyDrafts,
  } = useReplyDrafts(questionDate);

  const registerDraft = useCommunityDraftDate(
    questionDate,
    isSaving || hasReplyDrafts || (step === 'answer' && (hasDraft || returnToCommunity)),
    onDraftDateChange,
  );

  // 탭은 언마운트되지 않아 방송일 경계(KST 05:59)를 넘겨도 상태가 그대로 남는다 —
  // 어제 답을 썼다는 이유로 오늘 질문에서 피드가 먼저 열린다. 날짜가 바뀌면 처음부터 다시 판정한다.
  // effect가 아니라 렌더 중 조정인 이유: effect로 하면 낡은 단계가 한 프레임 보였다가 바뀐다.
  const [lastDate, setLastDate] = useState(date);
  if (lastDate !== date) {
    setLastDate(date);
    setStepInitialized(false);
    setStep('answer');
    setReturnToCommunity(false);
  }

  // 답을 이미 남겼으면 피드부터 연다. 위 lastDate 블록과 같은 이유로 렌더 중에 정한다 —
  // effect면 작성 화면이 한 프레임 보였다가 피드로 바뀐다.
  if (!stepInitialized && isLoaded) {
    setStepInitialized(true);
    if (!isEditMode && existingAnswer) setStep('community');
  }

  const [deviceId, setDeviceId] = useState<string | null>(null);
  useEffect(() => {
    getOrCreateDeviceId().then(setDeviceId);
  }, []);

  // 세그먼트 탭(전체/내 별자리)과 별자리 필터는 독립 state로 관리한다 —
  // 필터를 걸어도 상단 탭 선택이 풀리지 않게 하기 위함.
  const [tab, setTab] = useState<AnswerFeedTab>('all');
  const [filterSign, setFilterSign] = useState<ZodiacSign | null>(null);
  const [sort, setSort] = useState<AnswerFeedSort>('latest');
  const [filterVisible, setFilterVisible] = useState(false);

  // 필터가 걸려 있으면 필터가 우선, 없으면 탭 기준.
  const scope: AnswerFeedScope =
    filterSign ?? (tab === 'mine' && zodiacSign ? zodiacSign : 'all');

  function handleChangeTab(next: AnswerFeedTab) {
    if (next === 'mine' && !zodiacSign) {
      showToast('내 별자리를 보려면 별자리를 먼저 설정해 주세요');
      return;
    }
    setTab(next);
    setFilterSign(null);
  }

  function handleSelectFilter(sign: ZodiacSign | null) {
    setFilterSign(sign);
    // 별자리 필터는 전체 답변 중 골라 보는 동작이므로 탭은 '전체'로 맞춘다.
    if (sign) setTab('all');
    setFilterVisible(false);
  }

  const {
    answers,
    snapshot: feedSnapshot,
    likedIds,
    myAnswerId,
    toggleLike,
    report,
    blockAuthor,
    blockedAuthors,
    loading: feedLoading,
    error: feedError,
    likesStatus,
    refetch: refetchFeed,
  } = useAnswerFeed(
    step === 'community' ? questionDate : null,
    scope,
    sort,
    deviceId,
  );

  // 내 답변은 상단 고정 카드가 전담하므로 목록에서는 뺀다 — 남겨두면 같은 글이 두 번 나오고,
  // 정작 답글이 달린 쪽이 스크롤해야 나오는 쪽이 된다.
  const feedAnswers = useMemo(
    () => (myAnswerId ? answers.filter((a) => a.id !== myAnswerId) : answers),
    [answers, myAnswerId],
  );
  const myServerAnswer = useMemo(
    () =>
      myAnswerId ? (answers.find((a) => a.id === myAnswerId) ?? null) : null,
    [answers, myAnswerId],
  );

  // 답글 조회는 feedAnswers가 아니라 answers(내 답변을 빼기 전) 기준이다 — 상단 고정 카드도
  // 답글을 보여줘야 한다. 다른 별자리로 필터를 걸면 answers에서도 내 답변이 빠지지만 카드는
  // 그대로 남으므로, 그때는 id를 따로 얹어 그 카드의 답글까지 사라지지 않게 한다.
  const answerIds = useMemo(() => {
    const ids = answers.map((a) => a.id);
    if (myAnswerId && !ids.includes(myAnswerId)) ids.push(myAnswerId);
    return ids;
  }, [answers, myAnswerId]);
  const {
    repliesByAnswer,
    likedReplyIds,
    myReplyIdByAnswer,
    loaded: repliesLoaded,
    loading: repliesLoading,
    fetchedFor: repliesFetchedFor,
    saveReply,
    deleteReply,
    toggleReplyLike,
    reportReply,
    refetch: refetchReplies,
  } = useAnswerReplies(answerIds, deviceId, zodiacSign ?? null, blockedAuthors);

  // 화면에 다시 나타날 수 없는 답변·답글에 걸린 초안은 보이지 않으면서 방송일만 붙잡는다.
  // 끝난 조회 결과로만 판단한다 — 새로고침·범위 변경 중에 목록이 잠깐 비었다고 지우면 초안이 유실된다.
  useEffect(() => {
    // 서버에서 지워졌거나 숨겨진 답변. 전체 범위이고 잘리지 않은 결과에서만 "없다"를 믿는다.
    // 내 답변은 빼고 본다 — 신고 누적으로 숨겨지면 공개 목록에서는 빠지지만 내 답변 카드와
    // 그 스레드는 그대로 보인다(myAnswerId 조회는 hidden_at을 거르지 않는다).
    if (
      feedSnapshot?.date === questionDate &&
      feedSnapshot.scope === 'all' &&
      feedSnapshot.complete
    ) {
      for (const answerId of new Set([...replyDrafts.keys(), ...replyEdits.keys()])) {
        if (answerId !== myAnswerId && !feedSnapshot.ids.has(answerId)) {
          clearReplyDraft(answerId);
        }
      }
    }
    // 다른 기기에서 지웠거나 신고 누적으로 숨겨진 내 답글의 수정.
    if (repliesFetchedFor) {
      for (const [answerId, edit] of replyEdits) {
        if (!repliesFetchedFor.has(answerId)) continue;
        const stillMine = myReplyIdByAnswer.get(answerId) === edit.replyId;
        const visible = (repliesByAnswer.get(answerId) ?? []).some(
          (r) => r.id === edit.replyId,
        );
        if (!stillMine || !visible) endReplyEdit(answerId);
      }
    }
  }, [
    feedSnapshot,
    myAnswerId,
    questionDate,
    replyDrafts,
    replyEdits,
    repliesFetchedFor,
    myReplyIdByAnswer,
    repliesByAnswer,
    clearReplyDraft,
    endReplyEdit,
  ]);

  const { showToast, toastProps } = useToast();

  // 저장 요청 중인 답변. 저장이 끝나기 전에 내 답글 id가 먼저 들어와도 아래 effect가 초안을 건드리지 않게 한다.
  const savingReplyRef = useRef(new Set<string>());
  // 저장 중에는 아래 정리 effect가 그 답변을 건너뛰므로, 저장이 끝나면 한 번 더 돌게 한다.
  // 그사이 조회가 끝나 내 답글이 확인됐는데 저장이 실패하면, 그대로는 숨은 초안이 남는다.
  const [replySaveSettled, setReplySaveSettled] = useState(0);

  /**
   * 내 답글이 이미 있는 답변에 남은 새 답글 초안을 정리한다. 새 답글은 답변당 하나라 그대로는 저장할 수 없고,
   * 작성창도 닫혀 있어 남겨 두면 보이지 않는 초안이 방송일을 붙잡는다.
   * - 본문이 같으면 이미 저장된 것이다(응답이 끊겨 다시 누른 경우).
   * - 그 답글을 아직 고칠 수 있으면 본문을 수정으로 옮겨 사용자가 직접 저장하게 한다.
   * - 고칠 수 없으면(기한 지남·숨김) 비운다.
   * existing이 null이면 숨겨진 답글이다.
   */
  const settleDraftOnMyReply = useCallback(
    (
      answerId: string,
      body: string,
      existing: PublicReply | null,
      authorHash?: string,
    ): 'same' | 'moved' | 'cleared' => {
      if (existing && existing.body === body.trim()) {
        clearReplyDraft(answerId);
        return 'same';
      }
      if (existing && canEditByCreatedAt(existing.created_at)) {
        // 수정을 먼저 만든다 — 초안을 먼저 비우면 차단 정리용 작성자 기록이 함께 지워진다.
        startReplyEdit(answerId, existing, authorHash);
        changeReplyEdit(answerId, body);
        setReplyDraft(answerId, '');
        showToast('이미 남긴 답글이 있어 수정으로 옮겼어요. 확인 후 저장해 주세요');
        return 'moved';
      }
      clearReplyDraft(answerId);
      showToast('이 답변에는 이미 남긴 답글이 있어 쓰던 내용은 지웠어요');
      return 'cleared';
    },
    [clearReplyDraft, startReplyEdit, changeReplyEdit, setReplyDraft, showToast],
  );

  // 답글 조회가 실패한 동안 새 작성창에 쓴 초안. 다시 조회해 보니 내 답글이 있으면 작성창이 닫히므로 정리한다.
  // 끝난 조회 결과(fetchedFor)에 포함된 답변만 본다.
  useEffect(() => {
    if (!repliesFetchedFor) return;
    for (const [answerId, body] of replyDrafts) {
      if (!repliesFetchedFor.has(answerId) || savingReplyRef.current.has(answerId)) continue;
      const myReplyId = myReplyIdByAnswer.get(answerId);
      if (myReplyId === undefined) continue;
      // 수정 중이면 작성창은 수정 본문을 보여 주므로 이 초안은 다시 나타나지 않는다.
      if (replyEdits.has(answerId)) {
        setReplyDraft(answerId, '');
        continue;
      }
      const existing =
        (repliesByAnswer.get(answerId) ?? []).find((r) => r.id === myReplyId) ?? null;
      settleDraftOnMyReply(answerId, body, existing);
    }
  }, [
    replySaveSettled,
    repliesFetchedFor,
    replyDrafts,
    replyEdits,
    myReplyIdByAnswer,
    repliesByAnswer,
    setReplyDraft,
    settleDraftOnMyReply,
  ]);

  /**
   * 당겨서 새로고침.
   *
   * 답변/답글 모두 작성한 기기에서만 즉시 반영되고 남의 기기는 재진입해야 보였다.
   * 실시간 구독 없이 사용자가 직접 갱신할 수 있는 최소 수단이다.
   *
   * 스피너를 내리는 판단에 sawBusy가 필요한 이유: refetch는 tick만 올리는 동기 함수라
   * 이번 렌더의 feedLoading은 아직 false다. 그대로 비교하면 로딩이 시작되기도 전에
   * 스피너가 꺼진다. 로딩이 true였던 걸 한 번 본 뒤에만 내린다.
   */
  const [refreshing, setRefreshing] = useState(false);
  const sawBusyRef = useRef(false);

  function handleRefresh() {
    setRefreshing(true);
    sawBusyRef.current = false;
    refetchFeed();
    refetchReplies();
  }

  useEffect(() => {
    if (!refreshing) return;
    if (feedLoading || repliesLoading) {
      sawBusyRef.current = true;
      return;
    }
    if (sawBusyRef.current) setRefreshing(false);
  }, [refreshing, feedLoading, repliesLoading]);

  // 답변/답글 어느 쪽이든 같은 시트를 쓴다. 행 전체가 아니라 필요한 세 값만 들고 있으면
  // 핸들러가 kind만 보면 되고, 낡은 타깃이 이미 바뀐 행을 붙들 일도 없다.
  type ModerationTarget = {
    kind: 'answer' | 'reply';
    id: string;
    authorHash: string;
  };

  // 신고·차단 메뉴의 대상. 시트는 하나만 두고 대상만 바꿔 끼운다.
  // 확인 단계까지 시트 안에서 끝내므로 여기서 Modal을 추가로 띄우지 않는다.
  const [moderationTarget, setModerationTarget] =
    useState<ModerationTarget | null>(null);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  const [pendingDeleteReplyId, setPendingDeleteReplyId] = useState<
    string | null
  >(null);

  const myReplies = myAnswerId
    ? (repliesByAnswer.get(myAnswerId) ?? NO_REPLIES)
    : NO_REPLIES;
  const myReplyToMyAnswer = myAnswerId
    ? (myReplyIdByAnswer.get(myAnswerId) ?? null)
    : null;
  const myAnswerExpanded = myAnswerId !== null && expandedIds.has(myAnswerId);
  const newReplyCount = useNewReplyBadge({
    answerId: myAnswerId,
    replies: myReplies,
    myReplyId: myReplyToMyAnswer,
    expanded: myAnswerExpanded,
    loaded: repliesLoaded,
  });

  async function handleReport(reason: ReportReason) {
    if (!moderationTarget) return;
    const target = moderationTarget;
    setModerationTarget(null);

    const result =
      target.kind === 'answer'
        ? await report(target.id, reason)
        : await reportReply(target.id, reason);
    if (result.ok) {
      // 신고한 답변은 피드에서 사라진다. 보이지 않는 초안이 방송일을 붙잡지 않게 버린다.
      if (target.kind === 'answer') clearReplyDraft(target.id);
      showToast('신고했어요. 24시간 내에 검토할게요');
      return;
    }
    // 서버에 닿지도 못한 경우에만 네트워크를 안내한다. 서버가 거절한 건 사용자가 할 수 있는 게 없다.
    const message = result.offline
      ? '신고를 보내지 못했어요. 네트워크 연결을 확인해 주세요'
      : '신고를 보내지 못했어요. 잠시 후 다시 시도해 주세요';
    // 개발 빌드에서는 원인을 뒤에 덧붙인다 — 콘솔을 못 보는 실기기 QA에서 필요하다.
    // 사용자에게 보이는 문장을 대체하지는 않는다.
    showToast(
      __DEV__ && result.error ? `${message} (${result.error})` : message,
    );
  }

  async function handleBlock() {
    if (!moderationTarget) return;
    // 답변·답글이 같은 차단 Set(useAnswerFeed 소유)을 보므로 한 번 호출로 양쪽이 함께 사라진다.
    const target = moderationTarget;
    if (!target.authorHash) {
      showToast('작성자 정보를 확인하지 못했어요. 새로고침 후 다시 시도해 주세요');
      return;
    }
    blockAuthor(target.authorHash);
    clearDraftsByAuthor(target);
    setModerationTarget(null);
    try {
      await queueCommunityBlock({ kind: target.kind, id: target.id });
      showToast('차단했어요. 운영자에게 검토 요청을 전달해요');
      void flushCommunityBlocks().catch(() => {});
    } catch {
      showToast('차단했지만 검토 요청을 저장하지 못했어요. 신고하기 또는 개발자 문의를 이용해 주세요');
    }
  }

  // 차단한 작성자의 답변은 모두 사라지므로 거기 달던 답글 초안도 함께 버린다.
  // 필터·탭 때문에 지금 피드에 없는 같은 작성자의 답변도 있어 초안에 기록해 둔 작성자로 찾는다.
  function clearDraftsByAuthor(target: ModerationTarget) {
    if (target.kind === 'answer') clearReplyDraft(target.id);
    clearReplyDraftsByAuthor(target.authorHash);
  }

  function handleToggleReplies(answerId: string) {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(answerId)) {
        next.delete(answerId);
        // 작성창에 포커스가 있는 채로 접히면 키보드만 덩그러니 남는다.
        Keyboard.dismiss();
      } else {
        next.add(answerId);
      }
      return next;
    });
  }

  async function handleSaveReply(
    answerId: string,
    body: string,
    replyId: string | null,
    authorHash?: string,
  ): Promise<boolean> {
    if (containsObjectionableContent(body)) {
      showToast(CONTENT_FILTER_MESSAGE);
      return false;
    }
    savingReplyRef.current.add(answerId);
    let result: SaveReplyOutcome;
    try {
      result = await saveReply(answerId, body, replyId);
    } finally {
      savingReplyRef.current.delete(answerId);
      setReplySaveSettled((n) => n + 1);
    }
    switch (result.status) {
      case 'saved':
        clearReplyDraft(answerId);
        Keyboard.dismiss();
        return true;
      case 'exists':
        // 몰랐던 내 답글이 이미 있다. 그 답글을 받아 오지 못했으면 고칠 수 있는지 모르므로
        // 초안을 그대로 둔다 — 이어진 재조회로 내 답글이 확인되면 아래 effect가 같은 규칙으로 정리한다.
        if (result.reply === null) {
          showToast('답글을 저장하지 못했어요. 잠시 후 다시 시도해 주세요');
          return false;
        }
        if (
          settleDraftOnMyReply(
            answerId,
            body,
            result.hidden ? null : result.reply,
            authorHash,
          ) === 'same'
        ) {
          Keyboard.dismiss();
          return true;
        }
        return false;
      case 'missing':
        // 다른 기기에서 지운 답글이다. 다시 만들지 않고 고치던 본문을 새 답글 작성창으로 옮긴다.
        endReplyEdit(answerId);
        setReplyDraft(answerId, body, authorHash);
        showToast('수정하던 답글이 삭제됐어요. 새 답글로 다시 남길 수 있어요');
        return false;
      case 'failed':
        showToast('답글을 저장하지 못했어요. 잠시 후 다시 시도해 주세요');
        return false;
    }
  }

  async function confirmDeleteReply() {
    const replyId = pendingDeleteReplyId;
    setPendingDeleteReplyId(null);
    if (!replyId) return;

    const ok = await deleteReply(replyId);
    if (ok) endEditByReply(replyId);
    showToast(
      ok
        ? '삭제했어요'
        : '답글을 삭제하지 못했어요. 잠시 후 다시 시도해 주세요',
    );
  }

  /**
   * iOS의 KeyboardAvoidingView(behavior="padding")는 컨테이너만 줄이고 포커스된 입력창을
   * 스크롤해주지 않는다. 피드 아래쪽 카드의 작성창은 그대로 키보드 뒤에 가리므로 직접 올린다.
   */
  function handleComposerFocusBottom(bottomInWindow: number) {
    const visibleBottom = windowHeight - keyboardHeightRef.current - 24;
    if (bottomInWindow <= visibleBottom) return;
    scrollRef.current?.scrollTo({
      y: scrollYRef.current + (bottomInWindow - visibleBottom),
      animated: true,
    });
  }

  const canSave = form.body.trim().length > 0;

  // 탭에는 나갈 곳이 없어 평소엔 뒤로가기를 감춘다. 단 수정 중에는 피드로 돌아갈
  // 유일한 수단이라 그때만 띄운다 — 없으면 저장 말고는 빠져나올 길이 없다.
  const showBack = !isTab || returnToCommunity;

  async function handleSave() {
    if (form.visibility === 'public' && zodiacSign && containsObjectionableContent(form.body)) {
      showToast(CONTENT_FILTER_MESSAGE);
      return;
    }
    const prevAnswerId = myAnswerId;
    let saved;
    try { saved = await save(); }
    catch { showToast('답변을 저장하지 못했어요. 다시 시도해 주세요'); return; }
    if (!saved) {
      showToast('공개 답변을 저장하지 못했어요. 연결 상태나 커뮤니티 이용 제한 여부를 확인해 주세요');
      return;
    }

    if (saved.visibility !== 'public') clearMyAnswerReplyDrafts(prevAnswerId);

    if (isEditMode) {
      router.back();
      return;
    }

    setStep('community');
    setReturnToCommunity(false);
    refetchFeed();
  }

  // 내 답변이 지워지거나 비공개가 되면 서버 행이 사라져 그 답변의 답글 영역도 없어진다.
  // 거기 남은 답글 초안은 다시 보이지 않으면서 방송일만 붙잡으므로 함께 버린다.
  function clearMyAnswerReplyDrafts(answerId: string | null) {
    if (answerId) clearReplyDraft(answerId);
  }

  async function handleDeleteMine() {
    const prevAnswerId = myAnswerId;
    try {
      if (!await remove()) {
        showToast('답변을 삭제하지 못했어요. 연결 상태를 확인하고 다시 시도해 주세요');
        return;
      }
    } catch {
      showToast('답변을 삭제하지 못했어요. 다시 시도해 주세요');
      return;
    }
    clearMyAnswerReplyDrafts(prevAnswerId);
    showToast('삭제했어요');
    // 탭에는 나갈 곳이 없다. 글을 지웠으니 다시 쓰는 자리로 되돌린다.
    if (isTab) {
      setStep('answer');
      setReturnToCommunity(false);
      return;
    }
    router.back();
  }

  function confirmDeleteMine() {
    setDeleteDialogVisible(false);
    void handleDeleteMine();
  }

  function handleEditMine() {
    setReturnToCommunity(true);
    setStep('answer');
  }

  function handleBack() {
    if (step === 'answer' && returnToCommunity) {
      Keyboard.dismiss();
      setStep('community');
      setReturnToCommunity(false);
      return;
    }

    if (isTab) return;
    router.back();
  }

  const header = (
    <View style={styles.headerWrap}>
      <FinalHeader
        onBackPress={showBack ? handleBack : undefined}
        subtitle="오늘의 질문"
      />
    </View>
  );

  return (
    <LinearGradient colors={gradients.screen} style={styles.fill}>
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={[styles.fill, { paddingBottom: androidKeyboardHeight }]}
      >
        <ResponsiveContainer>
          {isTab && header}
          <ScrollView
            ref={scrollRef}
            style={styles.scroll}
            contentContainerStyle={{
              // 상단 안전영역은 FinalHeader가 자기 paddingTop으로 처리한다 — 여기서 또 주면 이중이다.
              paddingTop: 0,
              paddingBottom: keyboardVisible ? 40 : 32,
            }}
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            // 답글 작성창을 키보드 위로 올릴 때 현재 오프셋이 필요하다. ref라 리렌더가 없다.
            onScroll={(e) => {
              scrollYRef.current = e.nativeEvent.contentOffset.y;
            }}
            scrollEventThrottle={16}
            // 답변 작성 단계에는 갱신할 목록이 없다.
            refreshControl={
              step === 'community' ? (
                <RefreshControl
                  refreshing={refreshing}
                  onRefresh={handleRefresh}
                  tintColor={colors.apricotDark}
                  colors={[colors.apricotDark]}
                />
              ) : undefined
            }
          >
            <View>
              {!isTab && header}

              <View style={styles.body}>
                {step === 'answer' ? (
                  // 빈 곳을 눌러 키보드를 내리는 동작은 답변 작성 단계에만 건다.
                  // 커뮤니티 단계까지 감싸면 답글 작성창의 여백·카운터를 눌러도 키보드가 내려간다.
                  <TouchableWithoutFeedback onPress={Keyboard.dismiss}>
                    <View>
                      {questionText && (
                        <QuestionAnswerForm
                          questionText={questionText}
                          body={form.body}
                          onChangeBody={(body) =>
                            setForm((f) => ({ ...f, body }))
                          }
                          isPublic={
                            zodiacSign !== null && form.visibility === 'public'
                          }
                          canPostPublic={
                            // 구버전 Android의 null 렌더링 크래시를 피하기 위한 임시 제한.
                            zodiacSign !== null
                          }
                          onChangeIsPublic={(isPublic) =>
                            setForm((f) => ({
                              ...f,
                              visibility: isPublic ? 'public' : 'private',
                            }))
                          }
                        />
                      )}
                    </View>
                  </TouchableWithoutFeedback>
                ) : (
                  <View style={styles.communitySection}>
                    <AnswerFeedTabs tab={tab} onChangeTab={handleChangeTab} />

                    <View style={styles.sortRow}>
                      <AnswerSortToggle
                        sort={sort}
                        onChangeSort={setSort}
                        isFiltered={filterSign !== null}
                        onOpenFilter={() => setFilterVisible(true)}
                      />
                    </View>

                    {questionText && (
                      <View style={styles.questionSummary}>
                        <Text style={styles.questionSummaryLabel}>
                          오늘의 질문
                        </Text>
                        <Text style={styles.questionSummaryText}>
                          {questionText}
                        </Text>
                      </View>
                    )}

                    {existingAnswer && (
                      <MyAnswerCard
                        answer={existingAnswer}
                        onEdit={handleEditMine}
                        onDelete={() => setDeleteDialogVisible(true)}
                        likeCount={myServerAnswer?.like_count ?? null}
                        // 비공개 답변은 서버에 행이 없어 답글이 달릴 수 없다 → 영역 자체를 붙이지 않는다.
                        replies={
                          myAnswerId === null
                            ? undefined
                            : {
                                count: repliesLoaded ? myReplies.length : null,
                                newCount: newReplyCount,
                                expanded: myAnswerExpanded,
                                onToggle: () => handleToggleReplies(myAnswerId),
                                thread: (
                                  <ReplyThread
                                    registerDraft={registerDraft}
                                    draft={replyDrafts.get(myAnswerId) ?? ''}
                                    onChangeDraft={(body) => setReplyDraft(myAnswerId, body)}
                                    edit={replyEdits.get(myAnswerId) ?? null}
                                    onStartEdit={(reply) => startReplyEdit(myAnswerId, reply)}
                                    onChangeEdit={(body) => changeReplyEdit(myAnswerId, body)}
                                    onEndEdit={() => endReplyEdit(myAnswerId)}
                                    replies={myReplies}
                                    likedReplyIds={likedReplyIds}
                                    myReplyId={myReplyToMyAnswer}
                                    canWrite={
                                      // Android 1.8.0+ 보급 후 null 답글을 허용할 때 제거한다.
                                      zodiacSign !== null
                                    }
                                    onToggleLike={toggleReplyLike}
                                    onOpenModeration={(reply) =>
                                      setModerationTarget({
                                        kind: 'reply',
                                        id: reply.id,
                                        authorHash: reply.author_hash,
                                      })
                                    }
                                    onSave={(body, replyId) =>
                                      handleSaveReply(myAnswerId, body, replyId)
                                    }
                                    onRequestDelete={setPendingDeleteReplyId}
                                    onComposerFocusBottom={
                                      handleComposerFocusBottom
                                    }
                                  />
                                ),
                              }
                        }
                      />
                    )}

                    {feedLoading ? (
                      <View style={styles.feedLoading}>
                        <ActivityIndicator color={colors.apricotDark} />
                      </View>
                    ) : feedError ? (
                      <View style={styles.feedEmpty}>
                        <Text style={styles.feedEmptyText}>답변을 불러오지 못했어요.</Text>
                        <Pressable accessibilityRole="button" onPress={refetchFeed} style={{ padding: 16 }}>
                          <Text style={{ color: colors.apricotDark }}>다시 불러오기</Text>
                        </Pressable>
                      </View>
                    ) : feedAnswers.length === 0 ? (
                      <View style={styles.feedEmpty}>
                        <Text style={styles.feedEmptyText}>
                          {myServerAnswer
                            ? '아직 다른 사람의 생각이 없어요'
                            : '아직 남겨진 생각이 없어요'}
                        </Text>
                      </View>
                    ) : (
                      <View style={styles.answerList}>
                        {likesStatus === 'error' && (
                          <Pressable accessibilityRole="button" onPress={refetchFeed} style={{ paddingVertical: 14 }}>
                            <Text style={styles.feedEmptyText}>공감 정보를 불러오지 못했어요 · 다시 시도</Text>
                          </Pressable>
                        )}
                        {feedAnswers.map((answer) => {
                          const replies = repliesByAnswer.get(answer.id) ?? [];
                          return (
                            <AnswerCard
                              key={answer.id}
                              answer={answer}
                              isMine={answer.id === myAnswerId}
                              likeDisabled={likesStatus !== 'ready'}
                              liked={likedIds.has(answer.id)}
                              onToggleLike={() => toggleLike(answer.id)}
                              onOpenModeration={() =>
                                setModerationTarget({
                                  kind: 'answer',
                                  id: answer.id,
                                  authorHash: answer.author_hash,
                                })
                              }
                              replyCount={repliesLoaded ? replies.length : null}
                              repliesExpanded={expandedIds.has(answer.id)}
                              onToggleReplies={() =>
                                handleToggleReplies(answer.id)
                              }
                            >
                              <ReplyThread
                                registerDraft={registerDraft}
                                draft={replyDrafts.get(answer.id) ?? ''}
                                onChangeDraft={(body) =>
                                  setReplyDraft(answer.id, body, answer.author_hash)
                                }
                                edit={replyEdits.get(answer.id) ?? null}
                                onStartEdit={(reply) =>
                                  startReplyEdit(answer.id, reply, answer.author_hash)
                                }
                                onChangeEdit={(body) => changeReplyEdit(answer.id, body)}
                                onEndEdit={() => endReplyEdit(answer.id)}
                                replies={replies}
                                likedReplyIds={likedReplyIds}
                                myReplyId={
                                  myReplyIdByAnswer.get(answer.id) ?? null
                                }
                                canWrite={
                                  // Android 1.8.0+ 보급 후 null 답글을 허용할 때 제거한다.
                                  zodiacSign !== null
                                }
                                onToggleLike={toggleReplyLike}
                                onOpenModeration={(reply) =>
                                  setModerationTarget({
                                    kind: 'reply',
                                    id: reply.id,
                                    authorHash: reply.author_hash,
                                  })
                                }
                                onSave={(body, replyId) =>
                                  handleSaveReply(
                                    answer.id,
                                    body,
                                    replyId,
                                    answer.author_hash,
                                  )
                                }
                                onRequestDelete={setPendingDeleteReplyId}
                                onComposerFocusBottom={
                                  handleComposerFocusBottom
                                }
                              />
                            </AnswerCard>
                          );
                        })}
                      </View>
                    )}
                  </View>
                )}
              </View>
            </View>
          </ScrollView>

          {step === 'answer' && (
            <View
              style={[
                styles.saveArea,
                // 탭에서는 바닥 안전영역을 탭바가 이미 먹었다.
                { paddingBottom: (isTab ? 0 : insets.bottom) + 16 },
              ]}
            >
              {!canSave && (
                <Text style={styles.saveHint}>
                  생각을 적으면 저장할 수 있어요
                </Text>
              )}
              <Pressable
                onPress={handleSave}
                disabled={!canSave || isSaving}
                style={({ pressed }) => [
                  styles.saveBtn,
                  (!canSave || isSaving) && styles.saveBtnDisabled,
                  pressed && canSave && !isSaving && { opacity: 0.8 },
                ]}
              >
                <Text style={styles.saveBtnText}>
                  {isSaving
                    ? '저장 중...'
                    : existingAnswer
                      ? '수정하기'
                      : '완료'}
                </Text>
              </Pressable>
            </View>
          )}
        </ResponsiveContainer>
      </KeyboardAvoidingView>

      <ZodiacFilterSheet
        visible={filterVisible}
        selectedId={filterSign}
        onClose={() => setFilterVisible(false)}
        onSelect={handleSelectFilter}
      />

      <AnswerModerationSheet
        visible={moderationTarget !== null}
        onClose={() => setModerationTarget(null)}
        onReport={handleReport}
        onBlock={handleBlock}
        subject={moderationTarget?.kind === 'reply' ? '답글' : '글'}
      />

      <ConfirmDialog
        visible={deleteDialogVisible}
        title="답변을 삭제할까요?"
        description="삭제한 답변은 되돌릴 수 없어요."
        confirmLabel="삭제"
        onCancel={() => setDeleteDialogVisible(false)}
        onConfirm={confirmDeleteMine}
      />

      {/*
        Modal 두 개가 동시에 present되면 iOS가 뒤엣것을 조용히 무시한다(BottomSheet 240ms 규칙과 같은 이유).
        현재 경로상 겹칠 일은 없지만, 답변 삭제 다이얼로그가 떠 있으면 이쪽은 아예 뜨지 않게 구조로 막아둔다.
      */}
      <ConfirmDialog
        visible={pendingDeleteReplyId !== null && !deleteDialogVisible}
        title="답글을 삭제할까요?"
        description="삭제한 답글은 되돌릴 수 없어요."
        confirmLabel="삭제"
        onCancel={() => setPendingDeleteReplyId(null)}
        onConfirm={() => void confirmDeleteReply()}
      />

      <Toast {...toastProps} />
    </LinearGradient>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  scroll: { flex: 1 },
  body: {
    paddingHorizontal: 24,
  },

  headerWrap: {
    marginBottom: 24,
  },
  communitySection: {
    gap: spacing.lg,
  },
  sortRow: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
  },
  questionSummary: {
    gap: 4,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: 12,
    backgroundColor: 'rgba(240,184,154,0.12)',
  },
  questionSummaryLabel: {
    fontSize: 11,
    fontFamily: 'NotoSansKR_600SemiBold',
    color: colors.apricotDark,
    lineHeight: 16,
  },
  questionSummaryText: {
    fontSize: 13,
    fontFamily: 'NotoSansKR_400Regular',
    color: colors.text,
    lineHeight: 20,
  },
  feedLoading: {
    paddingVertical: 40,
    alignItems: 'center',
  },
  feedEmpty: {
    paddingVertical: 40,
    alignItems: 'center',
  },
  feedEmptyText: {
    fontSize: 13,
    fontFamily: 'NotoSansKR_300Light',
    color: colors.textSoft,
    lineHeight: 20,
  },
  answerList: {
    gap: spacing.md,
  },

  saveArea: {
    paddingHorizontal: 24,
    paddingTop: 12,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    gap: spacing.sm,
  },
  saveHint: {
    fontSize: 12,
    fontFamily: 'NotoSansKR_300Light',
    color: colors.textSoft,
    textAlign: 'center',
    lineHeight: 18,
  },
  saveBtn: {
    backgroundColor: colors.apricotDark,
    paddingVertical: 15,
    borderRadius: 14,
    alignItems: 'center',
  },
  saveBtnDisabled: {
    backgroundColor: 'rgba(217,138,104,0.32)',
  },
  saveBtnText: {
    fontSize: 15,
    fontFamily: 'NotoSansKR_500Medium',
    color: '#FFFDF5',
    lineHeight: 22,
  },
});
