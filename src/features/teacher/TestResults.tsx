import { useEffect, useState, type SubmitEvent } from "react";
import { api } from "../../shared/api";
import { AnswerKey } from "./AnswerKey";
import { StudentAnswers } from "./StudentAnswers";

interface Results {
  canPublish: boolean;
  students: {
    uid: string;
    name: string;
    state: "notStarted" | "active" | "expired" | "checked" | "submitted";
    score: number | null;
    total: number | null;
    previous: string[];
    retake: boolean;
    leaves: number;
    removed: boolean;
  }[];
}

const labels = {
  notStarted: "Boshlamagan",
  active: "Ishlayapti",
  expired: "Vaqti tugagan, tekshirilmagan",
  checked: "Tekshirildi, ballni ko'rish uchun yangilang",
  submitted: "Yakunlagan",
};

export function TestResults({ testId }: { testId: string }) {
  const [data, setData] = useState<Results | null>(null);
  const [version, setVersion] = useState(0);
  const [error, setError] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [answersFor, setAnswersFor] = useState<string | null>(null);
  const url = `/api/teacher/results?testId=${testId}`;
  const reload = () => setVersion((v) => v + 1);

  useEffect(() => {
    api(url)
      .then(async (response) => {
        if (!response.ok) throw new Error();
        setData(await response.json());
        setError("");
      })
      .catch(() => setError("Natijalarni yuklab bo'lmadi"));
  }, [url, version]);

  async function post(path: string, body?: unknown) {
    setError("");
    try {
      const response = await api(path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: body ? JSON.stringify(body) : undefined,
      });
      if (!response.ok) {
        setError(((await response.json()) as { error: string }).error);
        return;
      }
      reload();
    } catch {
      setError("Server bilan bog'lanib bo'lmadi");
    }
  }

  return (
    <div>
      <button onClick={reload}>Yangilash</button>
      {data?.canPublish && (
        <button
          onClick={() =>
            confirm("Natijalar o'quvchilarga ko'rsatilsinmi?") && post(url)
          }
        >
          Natijalarni e'lon qilish
        </button>
      )}
      <button onClick={() => setShowKey(!showKey)}>Javoblar kaliti</button>
      {showKey && <AnswerKey testId={testId} onSaved={reload} />}
      {error && <p>{error}</p>}
      {!data && !error && <p>Yuklanmoqda...</p>}
      <ul>
        {data?.students.map((s) => (
          <li key={s.uid}>
            {s.name}
            {s.removed && " (guruhdan chiqarilgan)"}:{" "}
            {s.state === "submitted"
              ? `${s.score} / ${s.total}`
              : labels[s.state]}
            {s.previous.length > 0 && ` (oldingi: ${s.previous.join(", ")})`}
            {s.leaves > 0 && `, oynadan chiqdi: ${s.leaves} marta`}{" "}
            {!s.removed && (
              <>
                {s.retake
                  ? "Qayta ishlashga ruxsat berilgan"
                  : (s.state === "submitted" || s.state === "notStarted") && (
                      <button
                        onClick={() =>
                          confirm("Qayta ishlashga ruxsat berilsinmi?") &&
                          post(`${url}&studentId=${s.uid}`)
                        }
                      >
                        Qayta ishlashga ruxsat
                      </button>
                    )}
                {(s.state === "active" || s.state === "expired") && (
                  <AddTime
                    onAdd={(minutes) =>
                      post(
                        `/api/teacher/time?testId=${testId}&studentId=${s.uid}`,
                        { minutes },
                      )
                    }
                  />
                )}
              </>
            )}
            {s.state === "submitted" && (
              <button
                onClick={() =>
                  setAnswersFor(answersFor === s.uid ? null : s.uid)
                }
              >
                Javoblar
              </button>
            )}
            {answersFor === s.uid && (
              <StudentAnswers testId={testId} studentId={s.uid} />
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

function AddTime({ onAdd }: { onAdd: (minutes: number) => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const minutes = Number(new FormData(event.currentTarget).get("minutes"));
    setBusy(true);
    await onAdd(minutes);
    setBusy(false);
    setOpen(false);
  }

  if (!open)
    return <button onClick={() => setOpen(true)}>Vaqt qo'shish</button>;

  return (
    <form onSubmit={submit} style={{ display: "inline" }}>
      <input
        name="minutes"
        type="number"
        min={1}
        max={180}
        placeholder="Necha daqiqa?"
        required
        autoFocus
      />
      <button disabled={busy}>Qo'shish</button>
      <button type="button" onClick={() => setOpen(false)}>
        Bekor
      </button>
    </form>
  );
}
