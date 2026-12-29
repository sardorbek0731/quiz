import { useRef, useState } from "react";
import { api } from "../../shared/api";
import type { AvailableAnalysis } from "../../shared/analysisMode";
import { useResultView, type ViewKind } from "../../shared/useResultView";

const labels = { correct: "To‘g‘ri", wrong: "Noto‘g‘ri", blank: "Javobsiz" };
interface Question {
  number: number;
  text: string;
  state: keyof typeof labels;
  options?: { text: string; chosen: boolean; correct: boolean }[];
}

export function StudentAnalysis({
  testId,
  attemptId,
  analysis,
  title,
  onViewed,
}: {
  testId: string;
  attemptId: string;
  analysis: AvailableAnalysis;
  title: string;
  onViewed?: (kind: ViewKind) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [questions, setQuestions] = useState<Question[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const full = analysis.mode === "full";
  useResultView(
    testId,
    attemptId,
    "analysis",
    questions ? analysis : undefined,
    onViewed,
    dialog,
  );
  const label = full ? "Javoblar tahlili" : "Xatolarim";
  async function open() {
    setQuestions(null);
    setError("");
    setBusy(true);
    dialog.current?.showModal();
    try {
      const response = await api(
        `/api/student/analysis?testId=${testId}&version=${analysis.version}`,
        { headers: { "X-Attempt-Id": attemptId } },
      );
      const data = await response.json();
      if (
        !response.ok ||
        data.attemptId !== attemptId ||
        data.mode !== analysis.mode ||
        data.version !== analysis.version ||
        !Array.isArray(data.questions)
      )
        setError(data.error || "Natijangiz o‘zgardi. Natijani yangilang.");
      else setQuestions(data.questions);
    } catch {
      setError("Tahlilni yuklab bo‘lmadi. Qayta urinib ko‘ring.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <button
        type="button"
        disabled={busy}
        onClick={open}
        aria-haspopup="dialog"
      >
        {label}
      </button>
      <dialog ref={dialog} aria-label={title + " · " + label}>
        <h3>
          {title} · {label}
        </h3>
        {busy && <p role="status">Tahlil yuklanmoqda…</p>}
        {error && <p role="alert">{error}</p>}
        {questions && (
          <>
            {!full && (
              <p>Faqat noto‘g‘ri va javobsiz qolgan savollar ko‘rsatiladi.</p>
            )}
            {questions.length === 0 && (
              <p>Barcha savollarga to‘g‘ri javob bergansiz.</p>
            )}
            <ol>
              {questions.map((q) => (
                <li key={q.number} value={q.number}>
                  <p>
                    {q.text} — <strong>{labels[q.state]}</strong>
                  </p>
                  {full && (
                    <ul>
                      {q.options?.map((o, i) => (
                        <li key={i}>
                          {o.text}
                          {o.chosen && " (siz tanlagan)"}
                          {o.correct && " ✓ To‘g‘ri javob"}
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              ))}
            </ol>
          </>
        )}
        <button type="button" onClick={() => dialog.current?.close()}>
          Yopish
        </button>
      </dialog>
    </>
  );
}
