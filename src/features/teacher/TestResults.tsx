import { useEffect, useRef, useState, type SubmitEvent } from "react";
import { api } from "../../shared/api";
import { AnswerKey } from "./AnswerKey";
import { StudentAnswers } from "./StudentAnswers";

interface ManualReview {
  groupSize: number;
  absent: number;
  removed: number;
  graded: number;
  active: number;
  ungraded: number;
  pending: number;
  reason: string | null;
  revision: string | null;
}

interface Results {
  canPublish: boolean;
  cancelled: boolean;
  manual?: ManualReview;
  students: {
    uid: string;
    attemptId?: string;
    name: string;
    state: "notStarted" | "active" | "expired" | "submitted" | "ungraded";
    released?: boolean;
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
  submitted: "Yakunlagan",
  ungraded: "Ballni tekshirish kerak",
};

function ResultCounts({ review }: { review: ManualReview }) {
  return (
    <ul>
      <li>Guruhdagi o‘quvchilar — {review.groupSize}</li>
      <li>Baholangan — {review.graded}</li>
      <li>Ishlayotgan — {review.active}</li>
      <li>Baholashni kutayotgan — {review.ungraded}</li>
      <li>Qatnashmagan — {review.absent}</li>
      {review.removed > 0 && (
        <li>
          Urinishlardan {review.removed} tasi guruhdan chiqarilgan o‘quvchilarga
          tegishli.
        </li>
      )}
      <li>
        <strong>E’lon qilinadigan natijalar — {review.pending}</strong>
      </li>
    </ul>
  );
}

function ManualRelease({
  title,
  review,
  enabled,
  onPublish,
}: {
  title: string;
  review: ManualReview;
  enabled: boolean;
  onPublish: (revision: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const { revision, pending } = review;
  return (
    <section>
      <h3>Natijalarni e’lon qilish</h3>
      <ResultCounts review={review} />
      {review.reason && <p role="status">{review.reason}</p>}
      <button
        disabled={!enabled || !revision}
        onClick={() => dialog.current?.showModal()}
      >
        Natijalarni e’lon qilish
      </button>
      <dialog ref={dialog} aria-label="Natijalarni e’lon qilishni tasdiqlash">
        <h3>“{title}” natijalarini e’lon qilish</h3>
        <ResultCounts review={review} />
        <p>E’lon qilingan natijalarni qayta yashirib bo‘lmaydi.</p>
        <p>Keyingi urinishlar alohida tasdiq talab qiladi.</p>
        <button onClick={() => dialog.current?.close()}>
          Bekor qilish
        </button>{" "}
        <button
          disabled={!enabled || !revision}
          onClick={() => {
            dialog.current?.close();
            if (revision && enabled) onPublish(revision);
          }}
        >
          {pending} ta natijani e’lon qilish
        </button>
      </dialog>
    </section>
  );
}

export function TestResults({
  testId,
  title,
}: {
  testId: string;
  title: string;
}) {
  const [data, setData] = useState<Results | null>(null);
  const [version, setVersion] = useState(0);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [showKey, setShowKey] = useState(false);
  const [answersFor, setAnswersFor] = useState<string | null>(null);
  const url = `/api/teacher/results?testId=${testId}`;
  const reload = () => {
    setAnswersFor(null);
    setError("");
    setData(null);
    setVersion((v) => v + 1);
  };

  useEffect(() => {
    let active = true;
    api(url)
      .then(async (response) => {
        if (!response.ok) throw new Error();
        const result = await response.json();
        if (active) setData(result);
      })
      .catch(() => {
        if (active) setError("Natijalarni yuklab bo'lmadi");
      });
    return () => {
      active = false;
    };
  }, [url, version]);

  async function post(path: string, body?: unknown, attemptId?: string) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const response = await api(path, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(attemptId && { "X-Attempt-Id": attemptId }),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      if (!response.ok) {
        if (path === url || response.status === 412) setData(null);
        setError(((await response.json()) as { error: string }).error);
        return;
      }
      reload();
    } catch {
      if (path === url) setData(null);
      setError("Server bilan bog'lanib bo'lmadi. Natijalarni yangilang.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <button disabled={busy} onClick={reload}>
        Yangilash
      </button>
      {data?.manual && (
        <ManualRelease
          title={title}
          review={data.manual}
          enabled={data.canPublish && !busy}
          onPublish={(revision) => post(url, { revision })}
        />
      )}
      <button onClick={() => setShowKey(!showKey)}>Javoblar kaliti</button>
      {showKey && <AnswerKey testId={testId} onSaved={reload} />}
      {error && <p role="alert">{error}</p>}
      {!data && !error && <p>Yuklanmoqda...</p>}
      <ul>
        {data?.students.map((s) => (
          <li key={s.uid}>
            {s.name}
            {s.removed && " (guruhdan chiqarilgan)"}:{" "}
            {s.state === "submitted"
              ? `${s.score} / ${s.total}`
              : labels[s.state]}
            {s.released !== undefined &&
              (s.released ? " (e’lon qilingan)" : " (e’lon qilinmagan)")}
            {s.previous.length > 0 && ` (oldingi: ${s.previous.join(", ")})`}
            {s.leaves > 0 && `, oynadan chiqdi: ${s.leaves} marta`}{" "}
            {!data.cancelled && !s.removed && (
              <>
                {s.retake
                  ? "Qayta ishlashga ruxsat berilgan"
                  : (s.state === "submitted" || s.state === "notStarted") && (
                      <button
                        disabled={busy}
                        onClick={() =>
                          confirm("Qayta ishlashga ruxsat berilsinmi?") &&
                          post(
                            `${url}&studentId=${s.uid}`,
                            undefined,
                            s.attemptId ?? "none",
                          )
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
                        s.attemptId,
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
            {answersFor === s.uid && s.attemptId && (
              <StudentAnswers
                key={s.attemptId}
                attemptId={s.attemptId}
                testId={testId}
                studentId={s.uid}
              />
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
