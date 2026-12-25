import { useCallback, useEffect, useRef, useState } from "react";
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

export interface Result {
  finished: true;
  title: string;
  total: number;
  score: number | null;
}

export function TakeTest({
  attempt,
  onExit,
  onFinish,
}: {
  attempt: Attempt;
  onExit: () => void;
  onFinish: (result: Result) => void;
}) {
  const [left, setLeft] = useState(attempt.remaining);
  const [answers, setAnswers] = useState(attempt.answers);
  const [saving, setSaving] = useState(0);
  const [failed, setFailed] = useState<string[]>([]);
  const [finishError, setFinishError] = useState("");
  const [moved, setMoved] = useState(false);
  const queue = useRef(Promise.resolve());

  const finish = useCallback(async () => {
    setFinishError("");
    try {
      const response = await api(
        `/api/student/attempt?testId=${attempt.testId}`,
        { method: "PATCH" },
      );
      if (response.status === 409) setMoved(true);
      if (!response.ok) throw new Error();
      onFinish(await response.json());
    } catch {
      setFinishError("Yakunlab bo'lmadi, qayta urinib ko'ring");
    }
  }, [attempt.testId, onFinish]);

  useEffect(() => {
    const end = performance.now() + attempt.remaining;
    const timer = setInterval(() => {
      const rest = Math.max(0, end - performance.now());
      setLeft(rest);
      if (rest === 0) {
        clearInterval(timer);
        queue.current = queue.current.then(finish);
      }
    }, 500);
    return () => clearInterval(timer);
  }, [attempt, finish]);

  useEffect(() => {
    function onHide() {
      if (!document.hidden) return;
      api(`/api/student/leave?testId=${attempt.testId}`, {
        method: "POST",
        keepalive: true,
      }).catch(() => {});
    }
    document.addEventListener("visibilitychange", onHide);
    return () => document.removeEventListener("visibilitychange", onHide);
  }, [attempt.testId]);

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
        if (response.status === 409) setMoved(true);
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

  if (moved) {
    return (
      <div>
        <p>Bu test boshqa qurilmada ochilgan.</p>
        <button onClick={onExit}>Orqaga</button>
      </div>
    );
  }

  const seconds = Math.ceil(left / 1000);

  return (
    <div
      style={{ userSelect: "none" }}
      onCopy={(e) => e.preventDefault()}
      onCut={(e) => e.preventDefault()}
      onContextMenu={(e) => e.preventDefault()}
    >
      <h2>{attempt.title}</h2>
      <p>Diqqat: boshqa oynaga o'tishlar o'qituvchiga ko'rinadi.</p>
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
      <button
        disabled={saving > 0 || (failed.length > 0 && left > 0)}
        onClick={() => confirm("Test yakunlansinmi?") && finish()}
      >
        Testni yakunlash
      </button>
      {finishError && <p>{finishError}</p>}
      <button disabled={saving > 0} onClick={onExit}>
        Orqaga
      </button>
    </div>
  );
}
