import { useEffect, useRef, useState } from "react";
import { api } from "../../shared/api";

export interface Attempt {
  testId: string;
  title: string;
  remaining: number;
  answers: Record<string, string[]>;
  questions: {
    id: string;
    text: string;
    type: "single" | "multiple";
    options: { id: string; text: string }[];
  }[];
}

export function TakeTest({
  attempt,
  onExit,
}: {
  attempt: Attempt;
  onExit: () => void;
}) {
  const [left, setLeft] = useState(attempt.remaining);
  const [answers, setAnswers] = useState(attempt.answers);
  const [saving, setSaving] = useState(0);
  const [failed, setFailed] = useState<string[]>([]);
  const queue = useRef(Promise.resolve());

  useEffect(() => {
    const end = performance.now() + attempt.remaining;
    const timer = setInterval(
      () => setLeft(Math.max(0, end - performance.now())),
      500,
    );
    return () => clearInterval(timer);
  }, [attempt]);

  // Javoblar navbat bilan yuboriladi, eski javob yangisini bosib ketmaydi
  function save(questionId: string, optionIds: string[]) {
    setSaving((n) => n + 1);
    queue.current = queue.current.then(async () => {
      try {
        const response = await api(
          `/api/student/attempt?testId=${attempt.testId}`,
          {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ questionId, optionIds }),
          },
        );
        if (!response.ok) throw new Error();
        setFailed((ids) => ids.filter((id) => id !== questionId));
      } catch {
        setFailed((ids) => [...new Set([...ids, questionId])]);
      }
      setSaving((n) => n - 1);
    });
  }

  function choose(questionId: string, optionIds: string[]) {
    setAnswers((current) => ({ ...current, [questionId]: optionIds }));
    save(questionId, optionIds);
  }

  const seconds = Math.ceil(left / 1000);

  return (
    <div>
      <h2>{attempt.title}</h2>
      <p>
        Qolgan vaqt: {Math.floor(seconds / 60)}:
        {String(seconds % 60).padStart(2, "0")}
      </p>
      {left === 0 && <p>Vaqt tugadi</p>}

      {attempt.questions.map((question, index) => (
        <fieldset key={question.id} disabled={left === 0}>
          <legend>{index + 1}-savol</legend>
          <p>{question.text}</p>
          {question.options.map((option) => {
            const selected = answers[question.id] ?? [];
            return (
              <label key={option.id} style={{ display: "block" }}>
                <input
                  type={question.type === "single" ? "radio" : "checkbox"}
                  name={question.id}
                  checked={selected.includes(option.id)}
                  onChange={(e) =>
                    choose(
                      question.id,
                      question.type === "single"
                        ? [option.id]
                        : e.target.checked
                          ? [...selected, option.id]
                          : selected.filter((id) => id !== option.id),
                    )
                  }
                />{" "}
                {option.text}
              </label>
            );
          })}
        </fieldset>
      ))}

      <p>
        {saving > 0
          ? "Saqlanmoqda..."
          : failed.length
            ? "Ba'zi javoblar saqlanmadi"
            : "Saqlandi ✅"}
      </p>
      {failed.length > 0 && saving === 0 && (
        <button onClick={() => failed.forEach((id) => save(id, answers[id]))}>
          Qayta yuborish
        </button>
      )}
      <button disabled={saving > 0} onClick={onExit}>
        Orqaga
      </button>
    </div>
  );
}
