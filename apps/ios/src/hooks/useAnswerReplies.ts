import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { containsObjectionableContent } from '@ohaasa/shared/lib/contentFilter';
import type { ZodiacSign } from '@ohaasa/shared/constants/zodiac';
import {
  addHiddenReplyId,
  getHiddenReplyIds,
  removeHiddenReplyId,
  type ReportReason,
} from '@ohaasa/shared/lib/moderation';
import {
  deletePublicReply,
  fetchMyLikedReplyIds,
  fetchMyReply,
  fetchMyReplyIds,
  fetchRepliesForAnswers,
  reportReply as reportReplyRemote,
  toggleReplyLike as toggleReplyLikeRemote,
  insertPublicReply,
  updatePublicReply,
  type PublicReply,
  type ReportResult,
  REPLY_FETCH_LIMIT,
} from '@ohaasa/shared/lib/supabase';

/**
 * - saved: 저장됨
 * - exists: 새 답글이 거절됨 — 이 답변에 내 답글이 이미 있다. reply는 받아 온 기존 답글(받지 못했으면 null)
 * - missing: 고치려던 내 답글이 서버에 없다(다른 기기에서 삭제 등). 다시 만들지 않는다
 * - failed: 네트워크·서버 거절 등
 */
export type SaveReplyOutcome =
  | { status: 'saved' }
  | { status: 'exists'; reply: PublicReply | null; hidden: boolean }
  | { status: 'missing' }
  | { status: 'failed' };

type UseAnswerRepliesResult = {
  /** answer_id → 이 기기에 보이는 답글, 오래된 순. 차단·숨김 필터를 거친 결과다. */
  repliesByAnswer: Map<string, PublicReply[]>;
  likedReplyIds: Set<string>;
  /** answer_id → 내 답글 id. 자동 숨김된 것도 포함한다(작성창 재노출 = 숨김 우회 방지). */
  myReplyIdByAnswer: Map<string, string>;
  /**
   * 첫 조회가 끝났는지. 로딩 중에도 직전 데이터는 그대로 들고 있으므로,
   * 배지 숫자를 감출지 판단할 때는 loading이 아니라 이 값을 봐야 한다
   * (loading으로 판단하면 당겨서 새로고침할 때마다 숫자가 사라졌다 돌아온다).
   */
  loaded: boolean;
  loading: boolean;
  /**
   * 지금 들고 있는 답글·내 답글 id가 어느 답변들로 조회한 결과인지. 조회 중이거나
   * 상한에 걸려 잘렸으면 null이다. 여기 포함된 답변에 대해서만 "내 답글이 없다"를 믿을 수 있다.
   */
  fetchedFor: ReadonlySet<string> | null;
  /**
   * replyId가 null이면 새 답글, 있으면 그 답글 수정. 성공하면 목록에 즉시 반영된다(refetch 없음).
   * 결과는 SaveReplyOutcome 참고.
   */
  saveReply: (
    answerId: string,
    body: string,
    replyId: string | null,
  ) => Promise<SaveReplyOutcome>;
  deleteReply: (replyId: string) => Promise<boolean>;
  toggleReplyLike: (replyId: string) => void;
  reportReply: (replyId: string, reason: ReportReason) => Promise<ReportResult>;
  refetch: () => void;
};

/**
 * 피드에 보이는 답변들의 답글을 하루치 한 번에 받아 관리한다.
 *
 * 답변별로 따로 조회하지 않는 이유: 피드가 무페이지네이션이라 답변 id 목록이 이미 전부 손에 있고,
 * 배지("답글 N")와 목록을 같은 배열에서 뽑아야 둘이 어긋나지 않는다. 서버가 세어준 숫자를 쓰면
 * 차단·로컬 숨김을 반영할 수 없어 "답글 3"인데 펼치면 한 줄만 나오는 상태가 된다.
 *
 * blockedAuthors는 useAnswerFeed에서 받아온다 — 여기서 따로 읽으면 두 목록이 서로 다른 Set을 보게 된다.
 */
/** 새 답글 저장이 같은 답변의 삭제 응답을 기다리는 최대 시간 */
const DELETE_WAIT_MS = 10_000;

export function useAnswerReplies(
  answerIds: string[],
  deviceId: string | null,
  zodiacSign: ZodiacSign | null,
  blockedAuthors: Set<string>,
): UseAnswerRepliesResult {
  // 그룹핑된 Map이 아니라 평면 배열로 들고 있는다. 낙관적 갱신이 useAnswerFeed와
  // 글자 그대로 같은 setReplies(prev => prev.map(...)) 형태가 되기 때문이다.
  const [replies, setReplies] = useState<PublicReply[]>([]);
  const [likedReplyIds, setLikedReplyIds] = useState<Set<string>>(new Set());
  const [myReplyIdByAnswer, setMyReplyIdByAnswer] = useState<
    Map<string, string>
  >(new Map());
  const [hiddenReplyIds, setHiddenReplyIds] = useState<Set<string>>(new Set());
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(true);
  const [fetchedFor, setFetchedFor] = useState<ReadonlySet<string> | null>(null);
  const [reloadTick, setReloadTick] = useState(0);

  const refetch = useCallback(() => setReloadTick((n) => n + 1), []);

  // 저장·삭제로 서버의 답글이 바뀔 때마다 올린다. 조회하는 동안 이 값이 바뀌었으면 그 결과는
  // 바뀌기 전 상태일 수 있다(지운 내 답글이 남아 있거나 방금 쓴 답글이 빠져 있다). 그대로 반영하면
  // 화면이 지운 답글을 "이미 남긴 답글"로 보고 새로 쓰던 초안을 정리하므로, 버리고 다시 조회한다.
  const writeGenRef = useRef(0);
  // 진행 중인 삭제 요청(답글 id → 답변 id · 끝남). 삭제 요청 중에 끝난 조회는 번호가 같아도 지우는 중인
  // 답글을 들고 있을 수 있으므로 그 답글을 빼고 반영한다. 새 답글 저장은 같은 답변의 삭제가 끝나기를 기다린다.
  const pendingDeletesRef = useRef(
    new Map<string, { answerId: string; settled: Promise<void> }>(),
  );

  // answerIds는 매 렌더 새 배열이고, 원본인 useAnswerFeed.answers도 필터 결과 useMemo라
  // 차단/숨김이 바뀔 때마다 참조가 달라진다. 그대로 deps에 넣으면 무한 refetch가 된다.
  const idsKey = answerIds.join(',');
  const answerIdsRef = useRef(answerIds);
  // 렌더 중에 쓰면 안 되므로 effect로 옮긴다. 아래 조회 effect보다 먼저 선언돼 있어야
  // 같은 렌더에서 최신 배열을 보고 조회가 돈다 — effect는 선언 순서대로 실행된다.
  useEffect(() => {
    answerIdsRef.current = answerIds;
  });

  useEffect(() => {
    let cancelled = false;
    getHiddenReplyIds().then((hidden) => {
      if (!cancelled) setHiddenReplyIds(hidden);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const ids = answerIdsRef.current;

    if (!deviceId || ids.length === 0) {
      setReplies([]);
      setLikedReplyIds(new Set());
      setMyReplyIdByAnswer(new Map());
      setFetchedFor(new Set());
      setLoading(false);
      return;
    }

    let cancelled = false;
    const gen = writeGenRef.current;
    setLoading(true);
    setFetchedFor(null);

    (async () => {
      let list: PublicReply[];
      let mine: Map<string, string>;
      try {
        [list, mine] = await Promise.all([
          fetchRepliesForAnswers(ids),
          fetchMyReplyIds(ids, deviceId),
        ]);
      } catch {
        // 실패하면 직전 답글을 그대로 두고 fetchedFor는 비워 둔다 — 빈 결과로 바꾸면
        // 배지가 0이 되고, 화면은 내 답글이 지워진 것으로 보고 수정 초안을 정리한다.
        if (!cancelled) setLoading(false);
        return;
      }
      if (cancelled) return;
      if (writeGenRef.current !== gen) {
        setReloadTick((n) => n + 1);
        return;
      }
      const complete = list.length < REPLY_FETCH_LIMIT;
      // 삭제 응답을 기다리지 않는다 — 응답이 끊기면 새로고침이 끝나지 않는다. 삭제가 실패하면
      // deleteReply가 되돌리고 다시 조회하므로, 지우는 중인 답글은 지워진 것으로 보고 빼 둔다.
      const deleting = pendingDeletesRef.current;
      if (deleting.size > 0) {
        list = list.filter((r) => !deleting.has(r.id));
        mine = new Map([...mine].filter(([, id]) => !deleting.has(id)));
      }
      setReplies(list);
      setMyReplyIdByAnswer(mine);
      setFetchedFor(complete ? new Set(ids) : null);

      const liked = await fetchMyLikedReplyIds(
        list.map((r) => r.id),
        deviceId,
      );
      if (cancelled) return;
      setLikedReplyIds(liked);
      setLoaded(true);
      setLoading(false);
    })();

    return () => {
      cancelled = true;
    };
  }, [idsKey, deviceId, reloadTick]);

  /**
   * 새 답글은 insert, 수정은 답글 id로 update — 하나의 upsert로 묶으면, 조회 실패로 내 답글을 모르는 채
   * 띄운 새 작성창이 기존 답글을 덮어쓴다(#121). 일부러 낙관적으로 처리하지 않는다 —
   * id · created_at · author_hash가 전부 서버 생성이고, 공감·삭제·수정기한 판정에 즉시 필요하다.
   * 임시 id를 발급해 나중에 맞추는 쪽이 코드도 실패 모드도 더 많다.
   */
  const saveReply = useCallback(
    async (
      answerId: string,
      body: string,
      replyId: string | null,
    ): Promise<SaveReplyOutcome> => {
      const trimmed = body.trim();
      // 임시 호환 정책: null 별자리를 처리하지 못하는 구버전 Android 사용자를 보호하기 위해
      // 별자리 미등록 사용자의 답글을 막는다. Android 1.8.0+ 보급 후 허용할 때 제거한다.
      // DB와 공용 타입의 zodiac_sign null 허용은 iOS 심사 대응 요구사항이므로 유지해야 한다.
      // UI가 우회되더라도 null 공개 행이 생기지 않게 저장 경계에서도 한 번 더 차단한다.
      if (!deviceId || !zodiacSign || trimmed.length === 0 || containsObjectionableContent(trimmed)) return { status: 'failed' };

      // 같은 답변의 내 답글을 지우는 중이면 끝나기를 기다린다. 삭제보다 먼저 서버에 닿으면 옛 답글에 막혀
      // "이미 있음"이 되고, 곧 지워질 답글이 되살아나 쓰던 본문이 그 답글로 정리된다. 응답이 끊길 수 있어 상한을 둔다.
      if (replyId === null) {
        const deleting = [...pendingDeletesRef.current.values()]
          .filter((d) => d.answerId === answerId)
          .map((d) => d.settled);
        if (deleting.length > 0) {
          await Promise.race([
            Promise.all(deleting),
            new Promise((resolve) => setTimeout(resolve, DELETE_WAIT_MS)),
          ]);
        }
      }

      const result =
        replyId === null
          ? await insertPublicReply(answerId, deviceId, zodiacSign, trimmed)
          : await updatePublicReply(replyId, deviceId, zodiacSign, trimmed);
      if (result.status !== 'failed') writeGenRef.current += 1;

      if (result.status === 'saved') {
        const saved = result.reply;
        setReplies((prev) => {
          const idx = prev.findIndex((r) => r.id === saved.id);
          if (idx === -1) return [...prev, saved];
          const next = [...prev];
          next[idx] = saved;
          return next;
        });
        setMyReplyIdByAnswer((prev) => new Map(prev).set(answerId, saved.id));
        return { status: 'saved' };
      }

      if (result.status === 'missing') {
        // 다른 기기에서 지워졌다. 목록에서도 빼야 새 답글 작성창이 열린다.
        setReplies((prev) => prev.filter((r) => r.id !== replyId));
        setMyReplyIdByAnswer((prev) => {
          if (prev.get(answerId) !== replyId) return prev;
          const next = new Map(prev);
          next.delete(answerId);
          return next;
        });
        return { status: 'missing' };
      }

      if (result.status === 'exists') {
        // 화면이 모르던 내 답글이 서버에 있다. 받아 와서 목록과 내 답글 id에 반영한다.
        let mine: Awaited<ReturnType<typeof fetchMyReply>> = null;
        try {
          mine = await fetchMyReply(answerId, deviceId);
        } catch {
          mine = null;
        }
        if (!mine) {
          // 받아 오지 못했으면 전체를 다시 불러온다 — 성공하면 작성창이 닫힌다.
          refetch();
          return { status: 'exists', reply: null, hidden: false };
        }
        const { reply, hidden } = mine;
        if (!hidden) {
          setReplies((prev) =>
            prev.some((r) => r.id === reply.id) ? prev : [...prev, reply],
          );
        }
        setMyReplyIdByAnswer((prev) => new Map(prev).set(answerId, reply.id));
        return { status: 'exists', reply, hidden };
      }

      return { status: 'failed' };
    },
    [deviceId, zodiacSign, refetch],
  );

  /**
   * 낙관적으로 지우고, 실패하면 원래 자리에 되돌린다.
   * 신고 누적으로 숨겨진 내 답글은 목록(replies)에 없고 내 답글 id에만 있다 — 그 id로도 지울 수 있어야
   * 화면의 "숨겨졌어요 + 삭제" 안내가 동작한다(#123).
   */
  const deleteReply = useCallback(
    async (replyId: string): Promise<boolean> => {
      if (!deviceId) return false;

      const removed = replies.find((r) => r.id === replyId) ?? null;
      const answerId =
        removed?.answer_id ??
        [...myReplyIdByAnswer].find(([, id]) => id === replyId)?.[0];
      if (answerId === undefined) return false;

      setReplies((prev) => prev.filter((r) => r.id !== replyId));
      setMyReplyIdByAnswer((prev) => {
        if (prev.get(answerId) !== replyId) return prev;
        const next = new Map(prev);
        next.delete(answerId);
        return next;
      });

      // 요청이 끝나면 번호를 올린다 — 요청 중에 시작해 끝난 뒤 도착한 조회는 삭제 전 상태일 수 있다.
      // 요청 중에 도착한 조회는 위 조회 effect가 이 답글을 빼고 반영한다.
      const request = deletePublicReply(replyId, deviceId).catch(() => false);
      const settled = request.then(() => {
        pendingDeletesRef.current.delete(replyId);
        writeGenRef.current += 1;
      });
      pendingDeletesRef.current.set(replyId, { answerId, settled });
      const ok = await request;
      // 응답이 DELETE_WAIT_MS보다 늦으면 그사이 새 답글 저장이 먼저 서버에 닿을 수 있다(saveReply 참고).
      if (ok) {
        // "이미 있음" 응답으로 지운 답글이 다시 들어왔을 수 있다 — 한 번 더 뺀다.
        setReplies((prev) => prev.filter((r) => r.id !== replyId));
        setMyReplyIdByAnswer((prev) => {
          if (prev.get(answerId) !== replyId) return prev;
          const next = new Map(prev);
          next.delete(answerId);
          return next;
        });
        return true;
      }

      if (removed) {
        setReplies((prev) =>
          [...prev.filter((r) => r.id !== removed.id), removed].sort((a, b) =>
            a.created_at.localeCompare(b.created_at),
          ),
        );
      }
      // 그사이 저장된 새 답글이 있으면 덮어쓰지 않는다.
      setMyReplyIdByAnswer((prev) =>
        prev.has(answerId) ? prev : new Map(prev).set(answerId, replyId),
      );
      // 응답만 끊기고 서버에서는 지워졌을 수 있다. 되돌린 내 답글을 확인된 것으로 두면 화면이
      // 그사이 쓴 새 답글 초안을 "이미 답글이 있다"고 보고 정리하므로, 다시 조회해 확인한다.
      setFetchedFor(null);
      refetch();
      return false;
    },
    [deviceId, replies, myReplyIdByAnswer, refetch],
  );

  const toggleReplyLike = useCallback(
    (replyId: string) => {
      if (!deviceId) return;

      const wasLiked = likedReplyIds.has(replyId);
      const nextLiked = !wasLiked;

      setLikedReplyIds((prev) => {
        const next = new Set(prev);
        if (nextLiked) next.add(replyId);
        else next.delete(replyId);
        return next;
      });
      setReplies((prev) =>
        prev.map((r) =>
          r.id === replyId
            ? { ...r, like_count: r.like_count + (nextLiked ? 1 : -1) }
            : r,
        ),
      );

      toggleReplyLikeRemote(replyId, deviceId, nextLiked).then((ok) => {
        if (ok) return;
        // 실패 시 롤백
        setLikedReplyIds((prev) => {
          const next = new Set(prev);
          if (nextLiked) next.delete(replyId);
          else next.add(replyId);
          return next;
        });
        setReplies((prev) =>
          prev.map((r) =>
            r.id === replyId
              ? { ...r, like_count: r.like_count + (nextLiked ? -1 : 1) }
              : r,
          ),
        );
      });
    },
    [deviceId, likedReplyIds],
  );

  /**
   * 낙관적으로 먼저 숨기고, 서버 전송이 실패하면 되돌린다.
   *
   * 실패해도 숨긴 채로 두면 사용자는 신고가 접수됐다고 믿는데 서버에는 아무것도 남지 않아
   * 그 답글이 영영 검토되지 않는다. "그냥 안 보고 싶다"는 요구는 차단(로컬 전용이라 항상 성공)이 담당한다.
   */
  const reportReply = useCallback(
    async (replyId: string, reason: ReportReason): Promise<ReportResult> => {
      setHiddenReplyIds((prev) => new Set(prev).add(replyId));
      await addHiddenReplyId(replyId);

      const result: ReportResult = deviceId
        ? await reportReplyRemote(replyId, deviceId, reason)
        : {
            ok: false,
            error: 'device_id 없음 — 신고 요청을 보내지 않았습니다',
          };

      if (result.ok) return result;

      setHiddenReplyIds((prev) => {
        const next = new Set(prev);
        next.delete(replyId);
        return next;
      });
      await removeHiddenReplyId(replyId);
      return result;
    },
    [deviceId],
  );

  const repliesByAnswer = useMemo(() => {
    const map = new Map<string, PublicReply[]>();
    for (const reply of replies) {
      if (hiddenReplyIds.has(reply.id)) continue;
      // author_hash가 비어 있으면 차단 검사를 건너뛴다 — Set에 빈 값이 섞여 있으면
      // author_hash 없는 답글이 한꺼번에 사라진다 (useAnswerFeed와 같은 가드).
      if (reply.author_hash && blockedAuthors.has(reply.author_hash)) continue;

      const list = map.get(reply.answer_id);
      if (list) list.push(reply);
      else map.set(reply.answer_id, [reply]);
    }
    return map;
  }, [replies, hiddenReplyIds, blockedAuthors]);

  return {
    repliesByAnswer,
    likedReplyIds,
    myReplyIdByAnswer,
    loaded,
    loading,
    fetchedFor,
    saveReply,
    deleteReply,
    toggleReplyLike,
    reportReply,
    refetch,
  };
}
