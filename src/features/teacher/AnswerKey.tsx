import { useEffect, useState } from "react";
import { api } from "../../shared/api";

interface Question {
  id: string;
  text: string;
  type: "single" | "multiple";
  options: { id: string; text: string }[];
  correct: string[];
}

export function AnswerKey({
  testId,
  onSaved,
}: {
  testId: string;
  onSaved: () => void;
}) {
  const [questions, setQuestions] = useState<Question[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const url = `/api/teacher/key?testId=${testId}`;

  useEffect(() => {
    api(url)
      .then(async (response) => {
        if (!response.ok) throw new Error();
        setQuestions(await response.json());
      })
      .catch(() => setMessage("Kalitni yuklab bo'lmadi"));
  }, [url]);

  function toggle(question: Question, optionId: string) {
    const correct =
      question.type === "single"
        ? [optionId]
        : question.correct.includes(optionId)
          ? question.correct.filter((id) => id !== optionId)
          : [...question.correct, optionId];
    setQuestions(
      (list) =>
        list?.map((q) => (q.id === question.id ? { ...q, correct } : q)) ??
        null,
    );
  }

  async function save(question: Question) {
    if (!confirm("Kalit o'zgartirilib, ballar qayta hisoblansinmi?")) return;
    setBusy(true);
    setMessage("");
    try {
      const response = await api(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          questionId: question.id,
          correct: question.correct,
        }),
      });
      const data = await response.json();
      if (response.ok) {
        setMessage(
          `Saqlandi ✅ Qayta hisoblangan urinishlar: ${data.regraded}`,
        );
        onSaved();
      } else {
        setMessage(data.error);
      }
    } catch {
      setMessage("Server bilan bog'lanib bo'lmadi");
    }
    setBusy(false);
  }

  return (
    <div>
      {message && <p>{message}</p>}
      {!questions && !message && <p>Yuklanmoqda...</p>}
      {questions?.map((question) => (
        <fieldset key={question.id} disabled={busy}>
          <p>{question.text}</p>
          {question.options.map((option) => (
            <label key={option.id} style={{ display: "block" }}>
              <input
                type={question.type === "single" ? "radio" : "checkbox"}
                name={`key-${testId}-${question.id}`}
                checked={question.correct.includes(option.id)}
                onChange={() => toggle(question, option.id)}
              />{" "}
              {option.text}
            </label>
          ))}
          <button onClick={() => save(question)}>Kalitni saqlash</button>
        </fieldset>
      ))}
    </div>
  );
}
