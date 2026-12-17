import { useCallback, useRef, useState } from 'react';

import { useFocusEffect } from 'expo-router';
import type { ZodiacSign } from '@ohaasa/shared/constants/zodiac';
import { getOrCreateDeviceId } from '@ohaasa/shared/lib/storage';
import { deletePublicAnswer, upsertPublicAnswer } from '@ohaasa/shared/lib/supabase';
import {
  deleteQuestionAnswer,
  getQuestionAnswer,
  upsertQuestionAnswer,
  type AnswerVisibility,
  type QuestionAnswer,
} from '@ohaasa/shared/lib/questionAnswers';

export type QuestionAnswerDraft = {
  body: string;
  visibility: AnswerVisibility;
};

type Params = {
  date: string;
  zodiacSign: ZodiacSign | null;
  questionText: string | null;
};

type UseQuestionAnswerFormResult = {
  form: QuestionAnswerDraft;
  setForm: (draft: QuestionAnswerDraft | null) => void;
  hasDraft: boolean;
  save: () => Promise<QuestionAnswer | null>;
  remove: () => Promise<void>;
  isSaving: boolean;
  existingAnswer: QuestionAnswer | null;
  isLoaded: boolean;
};

export function useQuestionAnswerForm({
  date,
  zodiacSign,
  questionText,
}: Params): UseQuestionAnswerFormResult {
  const [draft, setForm] = useState<QuestionAnswerDraft | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [existingAnswer, setExistingAnswer] = useState<QuestionAnswer | null>(
    null,
  );
  const [isLoaded, setIsLoaded] = useState(false);

  const readVersion = useRef(0);
  const form: QuestionAnswerDraft = draft ?? {
    body: existingAnswer?.body ?? '',
    visibility: zodiacSign ? existingAnswer?.visibility ?? 'public' : 'private',
  };

  // 기록에서 수정·삭제한 값은 다시 읽되, 입력 중인 초안과는 분리한다.
  useFocusEffect(
    useCallback(() => {
      const version = ++readVersion.current;
      void getQuestionAnswer(date).then((answer) => {
        if (version !== readVersion.current) return;
        setExistingAnswer(answer);
        setIsLoaded(true);
      });
      return () => { readVersion.current++; };
    }, [date]),
  );

  const save = useCallback(async (): Promise<QuestionAnswer | null> => {
    if (!date || !questionText || form.body.trim().length === 0) return null;

    setIsSaving(true);
    try {
      const deviceId = await getOrCreateDeviceId();
      // 별자리 없는 사용자의 공개 행은 구버전 Android에서 렌더링할 수 없다.
      // UI 잠금과 별개로 저장 경계에서도 비공개를 강제한다.
      const visibility: AnswerVisibility = zodiacSign
        ? form.visibility
        : 'private';

      const saved = await upsertQuestionAnswer({
        date,
        zodiacSign,
        questionText,
        body: form.body.trim(),
        visibility,
      });

      if (visibility === 'public' && zodiacSign) {
        await upsertPublicAnswer(date, deviceId, zodiacSign, saved.body);
      } else if (existingAnswer?.visibility === 'public') {
        await deletePublicAnswer(date, deviceId);
      }

      readVersion.current++;
      setExistingAnswer(saved);
      setForm(null);
      return saved;
    } finally {
      setIsSaving(false);
    }
  }, [date, zodiacSign, questionText, form, existingAnswer]);

  const remove = useCallback(async (): Promise<void> => {
    if (!date) return;

    const wasPublic = existingAnswer?.visibility === 'public';
    await deleteQuestionAnswer(date);

    if (wasPublic) {
      const deviceId = await getOrCreateDeviceId();
      await deletePublicAnswer(date, deviceId);
    }

    readVersion.current++;
    setExistingAnswer(null);
    setForm(null);
  }, [date, existingAnswer]);

  return { form, setForm, hasDraft: draft !== null, save, remove, isSaving, existingAnswer, isLoaded };
}
