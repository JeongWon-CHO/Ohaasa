import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
} from "react";
import { AppState } from "react-native";

import { resolveLatestDate, subscribeLatestDate } from "../lib/latestBroadcast";
import { nextBroadcastCheck } from "../lib/broadcastRefresh";

type HoroscopeDateContextValue = {
  selectedDate: string | null; // null = 항상 최신 날짜 사용
  latestDate: string | null; // Supabase에서 조회한 최신 방송일
  latestDateLoading: boolean;
  retryLatestDate: () => void;
  setSelectedDate: (date: string | null) => void;
  resetToLatestDate: () => void;
  isLatest: boolean; // selectedDate === null || selectedDate === latestDate
};

const HoroscopeDateContext = createContext<HoroscopeDateContextValue | null>(
  null,
);

export function HoroscopeDateProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const [selectedDate, setSelectedDateState] = useState<string | null>(null);
  const [latestDate, setLatestDate] = useState<string | null>(null);
  const [latestDateLoading, setLatestDateLoading] = useState(true);

  const [revision, setRevision] = useState(0);
  const retryLatestDate = useCallback(() => {
    setLatestDateLoading(true);
    setRevision(value => value + 1);
  }, []);

  useEffect(() => subscribeLatestDate(setLatestDate), []);

  useEffect(() => {
    let isMounted = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function loadLatestDate() {
      clearTimeout(timer);
      let date: string | null = null;
      try {
        date = await resolveLatestDate();
        if (isMounted && date) setLatestDate(date);
      } catch {
        // 조회 실패 시 마지막으로 확인한 방송일을 유지한다.
      } finally {
        if (isMounted) {
          setLatestDateLoading(false);
          clearTimeout(timer);
          timer = setTimeout(() => {
            if (AppState.currentState === "active") void loadLatestDate();
          }, nextBroadcastCheck(date));
        }
      }
    }
    void loadLatestDate();
    const subscription = AppState.addEventListener("change", (value) => {
      if (value === "active") void loadLatestDate();
    });
    return () => {
      isMounted = false;
      subscription.remove();
      clearTimeout(timer);
    };
  }, [revision]);

  const setSelectedDate = useCallback((date: string | null) => {
    setSelectedDateState(date);
  }, []);

  const resetToLatestDate = useCallback(() => {
    setSelectedDateState(null);
  }, []);

  // latestDate 로딩 중일 때도 selectedDate === null이면 최신으로 간주
  const isLatest = selectedDate === null || selectedDate === latestDate;

  return (
    <HoroscopeDateContext.Provider
      value={{
        selectedDate,
        latestDate,
        latestDateLoading,
        retryLatestDate,
        setSelectedDate,
        resetToLatestDate,
        isLatest,
      }}
    >
      {children}
    </HoroscopeDateContext.Provider>
  );
}

export function useHoroscopeDateContext() {
  const ctx = useContext(HoroscopeDateContext);
  if (!ctx)
    throw new Error(
      "useHoroscopeDateContext must be used within HoroscopeDateProvider",
    );
  return ctx;
}
