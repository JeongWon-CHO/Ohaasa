import { useCallback, useState } from "react";

import { canEditByCreatedAt } from "../lib/questionAnswers";

/** 수정 중인 내 답글. 수정 기한 판정용으로 원본 작성 시각을 함께 들고 있는다. */
export type ReplyEdit = { replyId: string; body: string; createdAt: string };

type Drafts = {
  date: string;
  /** 답변 id → 새 답글 본문 */
  drafts: ReadonlyMap<string, string>;
  /** 답변 id → 수정 중인 답글 */
  edits: ReadonlyMap<string, ReplyEdit>;
};

const NO_DRAFTS: ReadonlyMap<string, string> = new Map();
const NO_EDITS: ReadonlyMap<string, ReplyEdit> = new Map();

// 답글 작성창은 스레드를 접거나 새로고침·정렬·필터로 카드가 다시 그려지면 언마운트된다.
// 입력 중인 본문(새 답글·수정)을 화면이 답변 id별로 들고 있어야 다시 펼쳤을 때 복원되고, 그동안 방송일도 유지된다.
// 초안은 방송일에 묶인다. 날짜가 바뀌면 이전 날짜의 초안은 버린다.
export function useReplyDrafts(date: string) {
  const [state, setState] = useState<Drafts>(() => ({ date, drafts: NO_DRAFTS, edits: NO_EDITS }));
  const current = state.date === date ? state : { date, drafts: NO_DRAFTS, edits: NO_EDITS };

  const update = useCallback(
    (fn: (prev: Drafts) => Drafts) => {
      setState(prev => fn(prev.date === date ? prev : { date, drafts: NO_DRAFTS, edits: NO_EDITS }));
    },
    [date],
  );

  const setDraft = useCallback(
    (answerId: string, body: string) =>
      update(prev => {
        if ((prev.drafts.get(answerId) ?? "") === body) return prev;
        const drafts = new Map(prev.drafts);
        if (body.length > 0) drafts.set(answerId, body);
        else drafts.delete(answerId);
        return { ...prev, drafts };
      }),
    [update],
  );

  const startEdit = useCallback(
    (answerId: string, reply: { id: string; body: string; created_at: string }) =>
      update(prev => {
        const edits = new Map(prev.edits);
        edits.set(answerId, { replyId: reply.id, body: reply.body, createdAt: reply.created_at });
        return { ...prev, edits };
      }),
    [update],
  );

  const changeEdit = useCallback(
    (answerId: string, body: string) =>
      update(prev => {
        const edit = prev.edits.get(answerId);
        if (!edit || edit.body === body) return prev;
        const edits = new Map(prev.edits);
        edits.set(answerId, { ...edit, body });
        return { ...prev, edits };
      }),
    [update],
  );

  const endEdit = useCallback(
    (answerId: string) =>
      update(prev => {
        if (!prev.edits.has(answerId)) return prev;
        const edits = new Map(prev.edits);
        edits.delete(answerId);
        return { ...prev, edits };
      }),
    [update],
  );

  /** 답글을 삭제했을 때처럼 답글 id만 아는 경우 */
  const endEditByReply = useCallback(
    (replyId: string) =>
      update(prev => {
        const answerId = [...prev.edits].find(([, e]) => e.replyId === replyId)?.[0];
        if (answerId === undefined) return prev;
        const edits = new Map(prev.edits);
        edits.delete(answerId);
        return { ...prev, edits };
      }),
    [update],
  );

  /** 그 답변에 걸린 새 답글 초안과 수정 상태를 모두 버린다. */
  const clearDraft = useCallback(
    (answerId: string) => {
      setDraft(answerId, "");
      endEdit(answerId);
    },
    [setDraft, endEdit],
  );

  // 수정 기한(올린 날)이 지난 수정은 여기서 걸러낸다. 스레드 안에서만 판정하면 접힌 동안엔
  // 판정이 돌지 않아 보이지 않는 수정이 방송일을 붙잡는다. 새 방송일이 확인되면(포그라운드 복귀·정기 확인)
  // 탭 화면이 다시 렌더링되므로 그때 풀린다. 기한은 지나면 되돌아오지 않아 state에서 지우지 않는다.
  const liveEdits = liveOnly(current.edits);

  return {
    drafts: current.drafts,
    edits: liveEdits,
    setDraft,
    startEdit,
    changeEdit,
    endEdit,
    endEditByReply,
    clearDraft,
    hasDrafts: current.drafts.size > 0 || liveEdits.size > 0,
  };
}

function liveOnly(edits: ReadonlyMap<string, ReplyEdit>): ReadonlyMap<string, ReplyEdit> {
  if (edits.size === 0) return edits;
  const live = new Map([...edits].filter(([, e]) => canEditByCreatedAt(e.createdAt)));
  return live.size === edits.size ? edits : live;
}
