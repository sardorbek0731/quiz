import { useState } from "react";
import { api } from "../../shared/api";
import type { Bank, UsageQuestion } from "./QuestionUsage";

export interface BankQuestion extends UsageQuestion {
  topic: string;
  text: string;
  type: "single" | "multiple";
  options: { id: string; text: string }[];
  correct: string[];
  version: string | null;
  snapshot?: string;
}

export type SelectedQuestion = Omit<BankQuestion, "usage">;

// Bank faqat ochilganda yuklanadi. Yangilash muvaffaqiyatsiz tugasa,
// oxirgi olingan ro‘yxat va unga tegishli tarix birga qoladi.
export function useQuestionBank() {
  const [bank, setBank] = useState<Bank<BankQuestion> | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  async function load(saved?: string) {
    if (loading) return;
    setLoading(true);
    setError(false);
    try {
      const response = await api(
        "/api/teacher/questions?summary=1" +
          (saved ? "&saved=" + encodeURIComponent(saved) : ""),
        {
          cache: "no-store",
        },
      );
      if (!response.ok) throw new Error();
      const next: Bank<BankQuestion> = await response.json();
      if (!Array.isArray(next.questions) || !next.snapshot) throw new Error();
      if (!saved) setBank(next);
      else {
        if (next.questions.length !== 1 || next.questions[0].id !== saved)
          throw Error();
        const row = { ...next.questions[0], snapshot: next.snapshot };
        setBank(
          (current) =>
            current && {
              ...current,
              needsIndex: current.needsIndex || next.needsIndex,
              incomplete: current.incomplete || next.incomplete,
              questions: current.questions.some((q) => q.id === saved)
                ? current.questions.map((q) => (q.id === saved ? row : q))
                : [row, ...current.questions],
            },
        );
      }
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }
  function forgetQuestion(id: string) {
    // The history snapshot belongs to the tests, which deletion leaves intact.
    setBank(
      (current) =>
        current && {
          ...current,
          questions: current.questions.filter((q) => q.id !== id),
        },
    );
  }
  return {
    bank,
    loading,
    error,
    refresh: () => load(),
    refreshSaved: (id: string) => load(id),
    forgetQuestion,
  };
}
