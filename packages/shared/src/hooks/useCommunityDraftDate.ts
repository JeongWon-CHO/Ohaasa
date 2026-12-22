import { useCallback, useLayoutEffect, useState } from "react";

// 여러 답글을 동시에 작성할 수 있어 마지막 입력창이 해제될 때까지 방송일을 유지한다.
export function useCommunityDraftDate(
  date: string,
  answerActive: boolean,
  onChange?: (date: string | null) => void,
) {
  const [count, setCount] = useState(0);
  const registerDraft = useCallback(() => {
    setCount(n => n + 1);
    return () => setCount(n => n - 1);
  }, []);
  const active = answerActive || count > 0;
  useLayoutEffect(() => {
    onChange?.(active ? date : null);
  }, [active, date, onChange]);
  return registerDraft;
}
