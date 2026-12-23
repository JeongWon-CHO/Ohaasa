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
  /**
   * 답변 id → 그 답변 작성자의 author_hash. 차단하면 같은 작성자의 답변이 모두 사라지는데,
   * 별자리 필터·탭 때문에 지금 피드에 없는 답변도 있어 화면 목록만으로는 찾을 수 없다.
   */
  authors: ReadonlyMap<string, string>;
};

const NO_DRAFTS: ReadonlyMap<string, string> = new Map();
const NO_EDITS: ReadonlyMap<string, ReplyEdit> = new Map();
const NO_AUTHORS: ReadonlyMap<string, string> = new Map();

function empty(date: string): Drafts {
  return { date, drafts: NO_DRAFTS, edits: NO_EDITS, authors: NO_AUTHORS };
}

function withAuthor(authors: ReadonlyMap<string, string>, answerId: string, authorHash?: string) {
  if (!authorHash || authors.get(answerId) === authorHash) return authors;
  return new Map(authors).set(answerId, authorHash);
}

// 답글 작성창은 스레드를 접거나 새로고침·정렬·필터로 카드가 다시 그려지면 언마운트된다.
// 입력 중인 본문(새 답글·수정)을 화면이 답변 id별로 들고 있어야 다시 펼쳤을 때 복원되고, 그동안 방송일도 유지된다.
// 초안은 방송일에 묶인다. 날짜가 바뀌면 이전 날짜의 초안은 버린다.
export function useReplyDrafts(date: string) {
  const [state, setState] = useState<Drafts>(() => empty(date));
  const current = state.date === date ? state : empty(date);

  const update = useCallback(
    (fn: (prev: Drafts) => Drafts) => {
      setState(prev => dropOrphanAuthors(fn(prev.date === date ? prev : empty(date))));
    },
    [date],
  );

  const setDraft = useCallback(
    (answerId: string, body: string, authorHash?: string) =>
      update(prev => {
        if ((prev.drafts.get(answerId) ?? "") === body) return prev;
        const drafts = new Map(prev.drafts);
        if (body.length > 0) drafts.set(answerId, body);
        else drafts.delete(answerId);
        return { ...prev, drafts, authors: withAuthor(prev.authors, answerId, authorHash) };
      }),
    [update],
  );

  const startEdit = useCallback(
    (answerId: string, reply: { id: string; body: string; created_at: string }, authorHash?: string) =>
      update(prev => {
        const edits = new Map(prev.edits);
        edits.set(answerId, { replyId: reply.id, body: reply.body, createdAt: reply.created_at });
        return { ...prev, edits, authors: withAuthor(prev.authors, answerId, authorHash) };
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

  /** 차단한 작성자의 답변에 걸린 초안·수정을 모두 버린다. 빈 해시는 무시한다. */
  const clearByAuthor = useCallback(
    (authorHash: string) => {
      if (!authorHash) return;
      update(prev => {
        const targets = [...prev.authors].filter(([, hash]) => hash === authorHash).map(([id]) => id);
        if (!targets.some(id => prev.drafts.has(id) || prev.edits.has(id))) return prev;
        const drafts = new Map(prev.drafts);
        const edits = new Map(prev.edits);
        for (const id of targets) {
          drafts.delete(id);
          edits.delete(id);
        }
        return { ...prev, drafts, edits };
      });
    },
    [update],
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
    clearByAuthor,
    hasDrafts: current.drafts.size > 0 || liveEdits.size > 0,
  };
}

function liveOnly(edits: ReadonlyMap<string, ReplyEdit>): ReadonlyMap<string, ReplyEdit> {
  if (edits.size === 0) return edits;
  const live = new Map([...edits].filter(([, e]) => canEditByCreatedAt(e.createdAt)));
  return live.size === edits.size ? edits : live;
}

/** 초안도 수정도 남지 않은 답변의 작성자 기록은 지운다. 바뀐 게 없으면 같은 객체를 돌려준다. */
function dropOrphanAuthors(state: Drafts): Drafts {
  const orphan = [...state.authors.keys()].filter(id => !state.drafts.has(id) && !state.edits.has(id));
  if (orphan.length === 0) return state;
  const authors = new Map(state.authors);
  for (const id of orphan) authors.delete(id);
  return { ...state, authors };
}
