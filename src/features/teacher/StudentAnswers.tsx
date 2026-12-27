import { useEffect, useState } from "react";
import { api } from "../../shared/api";

export interface Answer {
  state: "correct" | "wrong" | "blank";
  id: string;
  text: string;
  chosen: string[];
  correct: string[];
  options: { id: string; text: string }[];
}

export function StudentAnswers({
  testId,
  studentId,
  attemptId,
}: {
  testId: string;
  studentId: string;
  attemptId: string;
}) {
  const [answers, setAnswers] = useState<Answer[] | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    api(`/api/teacher/answers?testId=${testId}&studentId=${studentId}`, {
      headers: { "X-Attempt-Id": attemptId },
    })
      .then(async (response) => {
        if (response.status === 412)
          return setError("Urinish o‘zgardi. Natijalarni yangilang.");
        if (!response.ok) throw new Error();
        setAnswers(await response.json());
      })
      .catch(() => setError("Javoblarni yuklab bo'lmadi"));
  }, [testId, studentId, attemptId]);

  if (!answers) return <p>{error || "Yuklanmoqda..."}</p>;

  return <AnswerList answers={answers} />;
}

const states = { correct: "To‘g‘ri", wrong: "Noto‘g‘ri", blank: "Javobsiz" };
export function AnswerList({ answers }: { answers: Answer[] }) {
  return (
    <>
      <p>
        To‘g‘ri — {answers.filter((a) => a.state === "correct").length}.
        Noto‘g‘ri — {answers.filter((a) => a.state === "wrong").length}.
        Javobsiz — {answers.filter((a) => a.state === "blank").length}.
      </p>
      <ol>
        {answers.map((answer) => (
          <li key={answer.id}>
            {answer.text}
            <ul>
              {answer.options.map((option) => (
                <li key={option.id}>
                  {option.text}
                  {answer.chosen.includes(option.id) && " (belgilagan)"}
                  {answer.correct.includes(option.id) && " ✅"}
                </li>
              ))}
            </ul>
            {states[answer.state]}
          </li>
        ))}
      </ol>
    </>
  );
}
