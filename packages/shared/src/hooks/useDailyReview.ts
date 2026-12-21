import { useCallback, useEffect, useState } from 'react';

import type { ZodiacSign } from '../constants/zodiac';
import type { HoroscopeSource } from '../types/horoscope';
import {
  type DailyReview,
  type DailyReviewDraft,
  getDailyReview,
  upsertDailyReview,
} from '../lib/dailyReviews';

type Params = {
  date: string | null;
  zodiacSign: ZodiacSign | null;
  horoscopeRank: number | null;
  sourceLabel?: string;
  horoscopeSource?: HoroscopeSource | null;
};

type UseDailyReviewResult = {
  form: DailyReviewDraft;
  setForm: React.Dispatch<React.SetStateAction<DailyReviewDraft>>;
  save: () => Promise<DailyReview | null>;
  isSaving: boolean;
  existingReview: DailyReview | null;
  isLoaded: boolean;
};

const EMPTY_DRAFT: DailyReviewDraft = {
  rating: null,
  memorableItems: [],
  note: '',
};

export function useDailyReview({ date, zodiacSign, horoscopeRank, sourceLabel, horoscopeSource }: Params): UseDailyReviewResult {
  const [form, setForm] = useState<DailyReviewDraft>(EMPTY_DRAFT);
  const [isSaving, setIsSaving] = useState(false);
  const [existingReview, setExistingReview] = useState<DailyReview | null>(null);
  const [isLoaded, setIsLoaded] = useState(false);

  useEffect(() => {
    if (!date || !zodiacSign) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- 읽을 대상이 없으니 로딩을 여기서 끝낸다. 비동기 경로가 없어 콜백으로 미룰 수 없다.
      setIsLoaded(true);
      return;
    }

    let cancelled = false;
    getDailyReview(date, zodiacSign).then((review) => {
      if (cancelled) return;
      setExistingReview(review);
      if (review) {
        setForm({
          rating: review.rating,
          memorableItems: review.memorableItems,
          note: review.note,
        });
      }
      setIsLoaded(true);
    });

    return () => { cancelled = true; };
  }, [date, zodiacSign]);

  const save = useCallback(async (): Promise<DailyReview | null> => {
    if (!date || !zodiacSign || form.rating === null) return null;

    setIsSaving(true);
    try {
      const saved = await upsertDailyReview({
        draft: { ...form, rating: form.rating },
        date,
        zodiacSign,
        horoscopeRank,
        sourceLabel,
        horoscopeSource,
      });
      setExistingReview(saved);
      return saved;
    } finally {
      setIsSaving(false);
    }
  }, [date, zodiacSign, horoscopeRank, sourceLabel, horoscopeSource, form]);

  return { form, setForm, save, isSaving, existingReview, isLoaded };
}
