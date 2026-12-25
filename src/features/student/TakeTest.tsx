import { useEffect, useState } from "react";

export interface Attempt {
  title: string;
  remaining: number;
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

  useEffect(() => {
    const end = performance.now() + attempt.remaining;
    const timer = setInterval(
      () => setLeft(Math.max(0, end - performance.now())),
      500,
    );
    return () => clearInterval(timer);
  }, [attempt]);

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
          {question.options.map((option) => (
            <label key={option.id} style={{ display: "block" }}>
              <input
                type={question.type === "single" ? "radio" : "checkbox"}
                name={question.id}
              />{" "}
              {option.text}
            </label>
          ))}
        </fieldset>
      ))}
      <button onClick={onExit}>Orqaga</button>
    </div>
  );
}
