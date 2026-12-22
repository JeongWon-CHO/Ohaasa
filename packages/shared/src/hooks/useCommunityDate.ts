import { useState } from "react";
import { useHoroscopeDateContext } from "../context/HoroscopeDateContext";

export function useCommunityDate() {
  const { latestDate, latestDateLoading, retryLatestDate } = useHoroscopeDateContext();
  const [draftDate, setDraftDate] = useState<string | null>(null);

  return {
    date: draftDate ?? latestDate,
    setDraftDate,
    loading: latestDateLoading,
    retry: retryLatestDate,
  };
}
