import { useEffect, useState } from "react";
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
  const url = `/api/teacher/results?testId=${testId}`;
  const [showKey, setShowKey] = useState(false);
  const [answersFor, setAnswersFor] = useState<string | null>(null);

  useEffect(() => {
    api(url)
      .then(async (response) => {
        if (!response.ok) throw new Error();
        setData(await response.json());
        setError("");
      })
      .catch(() => setError("Natijalarni yuklab bo'lmadi"));
  }, [url, version]);

  async function publish() {
    if (!confirm("Natijalar o'quvchilarga ko'rsatilsinmi?")) return;
    try {
      const response = await api(url, { method: "POST" });
      if (!response.ok) throw new Error();
      setVersion((v) => v + 1);
    } catch {
      setError("E'lon qilib bo'lmadi");
    }
  }

  async function allow(studentId: string) {
    if (!confirm("Qayta ishlashga ruxsat berilsinmi?")) return;
    setError("");
    try {
      const response = await api(`${url}&studentId=${studentId}`, {
        method: "POST",
      });
      if (!response.ok) throw new Error();
      setVersion((v) => v + 1);
    } catch {
      setError("Ruxsat berib bo'lmadi");
    }
  }

  async function addTime(studentId: string) {
    if (!confirm("10 daqiqa qo'shilsinmi?")) return;
    setError("");
    try {
      const response = await api(
        `/api/teacher/time?testId=${testId}&studentId=${studentId}`,
        {
          method: "POST",
        },
      );
      if (!response.ok) throw new Error();
      setVersion((v) => v + 1);
    } catch {
      setError("Vaqt qo'shib bo'lmadi");
    }
  }

  return (
    <div>
      <button onClick={() => setVersion((v) => v + 1)}>Yangilash</button>
      {data?.canPublish && (
        <button onClick={publish}>Natijalarni e'lon qilish</button>
      )}
      <button onClick={() => setShowKey(!showKey)}>Javoblar kaliti</button>
      {showKey && (
        <AnswerKey testId={testId} onSaved={() => setVersion((v) => v + 1)} />
      )}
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
                      <button onClick={() => allow(s.uid)}>
                        Qayta ishlashga ruxsat
                      </button>
                    )}
                {(s.state === "active" || s.state === "expired") && (
                  <button onClick={() => addTime(s.uid)}>+10 daqiqa</button>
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
