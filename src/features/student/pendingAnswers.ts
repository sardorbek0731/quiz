import type { Attempt } from "./TakeTest";

type Answers = Attempt["answers"];

// Faqat shu oynadagi urinishning server tasdiqlamagan tanlovlari saqlanadi.
export function pendingAnswers(attempt: Attempt) {
  const key = `quiz:pending:${attempt.testId}:${attempt.attemptId}`;
  const saved = { ...attempt.answers };
  const pending: Answers = {};
  try {
    const stored = JSON.parse(sessionStorage.getItem(key) ?? "{}");
    for (const { id, options, type } of attempt.questions) {
      const entry = stored?.[id];
      const choice: unknown = entry?.choice;
      if (
        !Array.isArray(choice) ||
        new Set(choice).size !== choice.length ||
        (type === "single" && choice.length > 1) ||
        !choice.every((value) => options.some((o) => o.id === value))
      )
        continue;
      const server = JSON.stringify(saved[id] ?? []);
      // Boshqa oynada saqlangan yangi javobni eskisi bilan almashtirmaymiz.
      if (
        server === JSON.stringify(entry.base) &&
        server !== JSON.stringify(choice)
      )
        pending[id] = choice;
    }
  } catch {
    // Brauzer xotirasi yopiq bo‘lsa ham serverga yuborish davom etadi.
  }

  function persist() {
    try {
      const changes = Object.entries(pending).map(([id, choice]) => [
        id,
        { base: saved[id] ?? [], choice },
      ]);
      if (changes.length)
        sessionStorage.setItem(
          key,
          JSON.stringify(Object.fromEntries(changes)),
        );
      else sessionStorage.removeItem(key);
    } catch {
      // Bunday holatda javob faqat ochiq oynada qoladi.
    }
  }
  return {
    restored: { ...pending },
    choose(id: string, choice: string[]) {
      pending[id] = choice;
      persist();
    },
    confirm(id: string, choice: string[]) {
      saved[id] = choice;
      // Oldingi so‘rov kelguncha o‘quvchi tanlovini o‘zgartirgan bo‘lishi mumkin.
      if (pending[id] === choice) delete pending[id];
      persist();
    },
    clear() {
      for (const id of Object.keys(pending)) delete pending[id];
      persist();
    },
  };
}
