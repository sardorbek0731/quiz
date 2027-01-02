import { bankFilter } from "../../shared/bankFilter";
import { useEffect, useRef, useState } from "react";
import { api } from "../../shared/api";
import type { Bank, UsageQuestion } from "./QuestionUsage";

export interface BankQuestion extends UsageQuestion {
  issue?: string;
  topic: string;
  text: string;
  type: "single" | "multiple";
  options: { id: string; text: string }[];
  correct: string[];
  version: string | null;
  snapshot?: string;
}

export type SelectedQuestion = Omit<BankQuestion, "usage">;

export const emptyFilter = { q: "", topic: "", type: "" };
type Filter = typeof emptyFilter;
type Page = Bank<BankQuestion> & {
  recent?: BankQuestion;
  current: string;
  next: string | null;
  needsSearchIndex: boolean;
  pinned: BankQuestion[];
};
export function useQuestionBank(selected: string[] = []) {
  const [bank, setBank] = useState<Page | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState(emptyFilter);
  const [previous, setPrevious] = useState<string[]>([]);
  const active = useRef<AbortController | null>(null);
  const pins = useRef(selected);
  // Oldingi sahifa ayni readTime bilan olinadi. Shu oynadagi tahrirlar
  // qaytishda eski versiyaga aylanmasligi uchun ularni alohida saqlaymiz.
  const changes = useRef(new Map<string, BankQuestion | null>());
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    pins.current = selected;
  }, [selected]);
  useEffect(
    () => () => {
      clearTimeout(timer.current);
      active.current?.abort();
    },
    [],
  );
  function cancel() {
    clearTimeout(timer.current);
    active.current?.abort();
    setLoading(false);
  }
  async function load(
    filters: Filter,
    cursor = "",
    history: string[] = [],
    fresh = false,
  ) {
    clearTimeout(timer.current);
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    const { signal } = controller;
    setLoading(true);
    setError("");
    const ids = fresh ? selected : [];
    try {
      const params = new URLSearchParams({
        summary: "1",
        page: "1",
        ...filters,
      });
      const response = await api("/api/teacher/questions?" + params, {
        signal,
        cache: "no-store",
        headers: {
          ...(cursor && { "X-Bank-Page": encodeURIComponent(cursor) }),
          ...(ids.length && { "X-Bank-Selected": ids.join(",") }),
        },
      });
      const data = await response.json();
      if (signal.aborted) return;
      if (!response.ok) {
        setError(data.error || "Bankni yangilang.");
        return;
      }
      const next: Page = data;
      if (
        !next.snapshot ||
        !next.current ||
        !Array.isArray(next.questions) ||
        !Array.isArray(next.pinned)
      )
        throw Error();
      if (!cursor) changes.current.clear();
      else
        next.questions = next.questions.flatMap((q) =>
          changes.current.has(q.id) ? (changes.current.get(q.id) ?? []) : q,
        );
      const incoming = new Set(
        [...next.questions, ...next.pinned].map((q) => q.id),
      );
      const retained = [
        ...(bank?.pinned ?? []),
        ...(bank?.questions ?? []),
        ...(bank?.recent ? [bank.recent] : []),
      ]
        .filter(
          (q) =>
            pins.current.includes(q.id) &&
            changes.current.get(q.id) !== null &&
            !ids.includes(q.id) &&
            !incoming.has(q.id),
        )
        .map((q) => ({ ...q, snapshot: q.snapshot ?? bank?.snapshot }));
      setBank({ ...next, pinned: [...next.pinned, ...retained] });
      setPrevious(history);
      setFilter(filters);
    } catch {
      if (!signal.aborted)
        setError("Bankni yuklab bo‘lmadi. Qayta urinib ko‘ring.");
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  }
  const refresh = () => load(filter, "", [], true);
  function removeRow(id: string) {
    // O‘chirishdan oldingi so‘rov eski qatorni qaytarib qo‘ymasin.
    cancel();
    changes.current.set(id, null);
    setBank(
      (current) =>
        current && {
          ...current,
          recent: current.recent?.id === id ? undefined : current.recent,
          questions: current.questions.filter((q) => q.id !== id),
          pinned: current.pinned.filter((q) => q.id !== id),
        },
    );
    if (
      bank?.questions.length === 1 &&
      bank.questions[0].id === id &&
      !bank.next &&
      previous.length
    )
      void load(filter, previous.at(-1), previous.slice(0, -1));
  }
  async function refreshSaved(id: string) {
    cancel();
    const controller = new AbortController();
    active.current = controller;
    const { signal } = controller;
    setLoading(true);
    setError("");
    try {
      const response = await api(
        "/api/teacher/questions?summary=1&saved=" + encodeURIComponent(id),
        { signal, cache: "no-store" },
      );
      const data: Bank<BankQuestion> = await response.json();
      if (signal.aborted) return;
      if (!response.ok || data.questions?.[0]?.id !== id || !data.snapshot)
        throw Error();
      const row = { ...data.questions[0], snapshot: data.snapshot };
      if (!bankFilter(filter.q, filter.topic, filter.type).matches(row)) {
        removeRow(id);
        return;
      }
      // Yangi savol ochilgan sahifaning vaqt kesimiga kirmaydi.
      // Uni sahifa chegarasini siljitmasdan alohida ko‘rsatamiz.
      const onPage = bank?.questions.some((q) => q.id === id);
      if (onPage || bank?.pinned.some((q) => q.id === id))
        changes.current.set(id, row);
      setBank(
        (current) =>
          current && {
            ...current,
            needsIndex: current.needsIndex || data.needsIndex,
            incomplete: current.incomplete || data.incomplete,
            recent: onPage ? current.recent : row,
            pinned: current.pinned.filter((q) => q.id !== id),
            questions: current.questions.map((q) => (q.id === id ? row : q)),
          },
      );
    } catch {
      if (!signal.aborted) setError("Savol saqlandi. Ro‘yxatni yangilang.");
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  }
  function search(filters: Filter, delay = false) {
    cancel();
    if (!delay) return void load(filters);
    setLoading(true);
    timer.current = setTimeout(() => void load(filters), 400);
  }
  return {
    bank,
    loading,
    error,
    refresh,
    refreshSaved,
    forgetQuestion: removeRow,
    filter,
    search,
    page: previous.length + 1,
    back: () => load(filter, previous.at(-1), previous.slice(0, -1)),
    forward: () =>
      bank?.next && load(filter, bank.next, [...previous, bank.current]),
  };
}
