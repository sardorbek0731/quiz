import { useEffect, useState } from "react";
import { api } from "../../shared/api";

interface Answer {
  id: string;
  text: string;
  chosen: string[];
  correct: string[];
  options: { id: string; text: string }[];
}

export function StudentAnswers({
  testId,
  studentId,
}: {
  testId: string;
  studentId: string;
}) {
  const [answers, setAnswers] = useState<Answer[] | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    api(`/api/teacher/answers?testId=${testId}&studentId=${studentId}`)
      .then(async (response) => {
        if (!response.ok) throw new Error();
        setAnswers(await response.json());
      })
      .catch(() => setError("Javoblarni yuklab bo'lmadi"));
  }, [testId, studentId]);

  if (!answers) return <p>{error || "Yuklanmoqda..."}</p>;

  return (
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
          {answer.chosen.length === 0 && "Javob berilmagan"}
        </li>
      ))}
    </ol>
  );
}
