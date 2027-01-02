import { hasVisibleText } from "../../shared/identity";
import { keyPolicy } from "../../shared/keyPolicy";
import { useEffect, useRef, useState } from "react";
import { api } from "../../shared/api";

interface Question {
  id: string;
  text: string;
  type: "single" | "multiple";
  options: { id: string; text: string }[];
  correct: string[];
}
interface Job {
  copies?: string[];
  id: string;
  phase: "previewing" | "ready" | "running" | "done" | "stale";
  questionId: string;
  before: string[];
  correct: string[];
  reason: string;
  version: number;
  processed: number;
  revision?: string;
  report?: {
    total: number;
    increased: number;
    decreased: number;
    unchanged: number;
    released: number;
    history: number;
  };
}
interface KeyData {
  cancelled?: boolean;
  archived?: boolean;
  version: number;
  revision: string;
  blocked: string | null;
  questions: Question[];
  job?: Job;
  historyUnavailable?: boolean;
  history: {
    copies?: string[];
    questionId: string;
    before: string[];
    after: string[];
    reason?: string;
    at: string;
    finishedAt?: string;
    version: number | null;
    status: string;
    count?: string;
  }[];
}
function choices(q: Question | undefined, ids: string[]) {
  return ids
    .map((id) => q?.options.find((o) => o.id === id)?.text ?? id)
    .join(", ");
}
async function load(url: string): Promise<KeyData> {
  const response = await api(url);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Kalitni yuklab bo‘lmadi.");
  return data;
}

export function AnswerKey({
  testId,
  onSaved,
}: {
  testId: string;
  onSaved: () => void;
}) {
  const [data, setData] = useState<KeyData | null>(null);
  const [editing, setEditing] = useState<Question | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const url = "/api/teacher/key?testId=" + testId;
  const generation = useRef<symbol | null>(null);

  useEffect(() => {
    const current = Symbol();
    generation.current = current;
    load(url)
      .then((result) => {
        if (generation.current === current) setData(result);
      })
      .catch(() => {
        if (generation.current === current)
          setError("Kalitni yuklab bo‘lmadi.");
      });
    return () => {
      generation.current = null;
    };
  }, [url]);

  async function act(command?: Record<string, unknown>) {
    if (busy) return;
    const current = Symbol();
    generation.current = current;
    setBusy(true);
    setMessage("");
    setError("");
    try {
      while (command) {
        const response = await api(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(command),
        });
        const result = await response.json();
        if (current !== generation.current) return;
        if (!response.ok)
          throw new Error(result.error || "Amalni yakunlab bo‘lmadi.");
        if (result.cancelled) {
          setMessage("Hisobot bekor qilindi. Ballar o‘zgarmadi.");
          break;
        }
        const next: Job = result;
        setData((old) => (old ? { ...old, job: next } : old));
        if (next.phase === "done") {
          setMessage(
            "Kalitning " +
              next.version +
              "-versiyasi saqlandi. Qayta hisoblangan urinishlar — " +
              next.processed +
              ".",
          );
          onSaved();
          break;
        }
        if (next.phase === "ready") break;
        command = { action: "advance", jobId: next.id };
      }
      const updated = await load(url);
      if (current !== generation.current) return;
      if (!command && data?.revision !== updated.revision) onSaved();
      setData(updated);
      setEditing(null);
      setReason("");
    } catch (e) {
      if (current === generation.current) {
        setError(
          e instanceof Error ? e.message : "Server bilan bog‘lanib bo‘lmadi.",
        );
        const latest = await load(url).catch(() => null);
        if (latest && current === generation.current) {
          if (latest.revision !== data?.revision) onSaved();
          setData(latest);
          setEditing(null);
        }
      }
    } finally {
      if (current === generation.current) setBusy(false);
    }
  }
  const job = data?.job;
  const readOnly = data?.cancelled || data?.archived;
  const active =
    !readOnly && job && job.phase !== "done" && job.phase !== "stale"
      ? job
      : null;
  const question = data?.questions.find((q) => q.id === active?.questionId);
  const report = active?.report;
  return (
    <section aria-label="Javoblar kaliti">
      <h3>Javoblar kaliti {data && "· V" + data.version}</h3>
      <button disabled={busy} onClick={() => act()}>
        Kalitni yangilash
      </button>
      {message && <p role="status">{message}</p>}
      {error && <p role="alert">{error}</p>}
      {!data && !error && <p>Yuklanmoqda...</p>}
      {data?.blocked && <p>{data.blocked}</p>}
      {job?.phase === "stale" && (
        <p role="alert">
          Test ma’lumotlari o‘zgargani sababli hisoblash to‘xtadi. Avvalgi kalit
          saqlandi.
        </p>
      )}
      {active && (
        <section aria-label="Qayta baholash hisoboti">
          <h4>V{active.version} uchun tuzatish</h4>
          <p>{question?.text}</p>
          <p>
            {choices(question, active.before)} →{" "}
            {choices(question, active.correct)}
          </p>
          {!!active.copies?.length && (
            <p role="alert">
              Shu kalit quyidagi savollarga ham qo‘llanadi —{" "}
              {active.copies
                .map((id) => data!.questions.findIndex((q) => q.id === id) + 1)
                .join(", ")}
              . Variantlar matniga qarab moslanadi.
            </p>
          )}
          <p>Sabab — {active.reason}</p>
          {report && (
            <ul>
              <li>
                Jami urinishlar — {report.total}, shundan tarixdagilari —{" "}
                {report.history}
              </li>
              <li>Bali oshadi — {report.increased}</li>
              <li>Bali kamayadi — {report.decreased}</li>
              <li>O‘zgarmaydi — {report.unchanged}</li>
              <li>O‘quvchilarga ochiq joriy natijalar — {report.released}</li>
            </ul>
          )}
          {active.phase === "ready" ? (
            <>
              <p>
                Barcha baholar tayyor bo‘lgach kalit yangilanadi. E’lon
                qilinmagan ballar yashirin qoladi.
              </p>
              <button
                disabled={busy || !!data?.blocked}
                onClick={() =>
                  act({
                    action: "confirm",
                    jobId: active.id,
                    revision: active.revision,
                  })
                }
              >
                Tasdiqlash va qayta baholash
              </button>
            </>
          ) : (
            <>
              <p role="status">
                {active.phase === "running"
                  ? "Qayta hisoblanmoqda"
                  : "Ta’siri tekshirilmoqda"}{" "}
                — {active.processed} ta urinish ko‘rildi.
              </p>
              {!busy && (
                <button
                  onClick={() => act({ action: "advance", jobId: active.id })}
                >
                  Davom ettirish
                </button>
              )}
            </>
          )}
          {active.phase !== "running" && (
            <button
              disabled={busy}
              onClick={() => act({ action: "cancel", jobId: active.id })}
            >
              Hisobotni bekor qilish
            </button>
          )}
        </section>
      )}
      {!active &&
        data?.questions.map((q, index) => {
          const draft = editing?.id === q.id ? editing : null;
          return (
            <fieldset key={q.id} disabled={busy}>
              <legend>
                {index + 1}. {q.text}
              </legend>
              <p>Amaldagi javob — {choices(q, q.correct)}</p>
              {readOnly ? null : draft ? (
                <>
                  {q.options.map((o) => (
                    <label key={o.id} style={{ display: "block" }}>
                      <input
                        type={q.type === "single" ? "radio" : "checkbox"}
                        name={"key-" + testId + "-" + q.id}
                        checked={draft.correct.includes(o.id)}
                        onChange={() =>
                          setEditing({
                            ...draft,
                            correct:
                              q.type === "single"
                                ? [o.id]
                                : draft.correct.includes(o.id)
                                  ? draft.correct.filter((id) => id !== o.id)
                                  : [...draft.correct, o.id],
                          })
                        }
                      />
                      {o.text}
                    </label>
                  ))}
                  <label>
                    Tuzatish sababi (ichki izoh)
                    <textarea
                      maxLength={500}
                      required
                      value={reason}
                      onChange={(event) => setReason(event.target.value)}
                    />
                  </label>
                  <p>
                    Sabab tuzatishlar tarixida saqlanadi. Bali o‘zgargan
                    o‘quvchilar avvalgi va yangi ballni ko‘radi.
                  </p>
                  <button
                    disabled={
                      !hasVisibleText(reason) ||
                      !draft.correct.length ||
                      (draft.correct.length === q.correct.length &&
                        draft.correct.every((id) => q.correct.includes(id)))
                    }
                    onClick={() => {
                      const policy = keyPolicy(
                        q.type,
                        draft.correct.length,
                        q.options.length,
                      );
                      const confirmException =
                        policy === "one" || policy === "all";
                      if (
                        confirmException &&
                        !confirm(
                          policy === "one"
                            ? "Ko‘p javobli savolda faqat bitta javob to‘g‘ri bo‘ladi. Tasdiqlaysizmi?"
                            : "Barcha variantlar to‘g‘ri bo‘ladi. Tasdiqlaysizmi?",
                        )
                      )
                        return;
                      void act({
                        action: "preview",
                        confirmException,
                        questionId: q.id,
                        correct: draft.correct,
                        reason,
                        revision: data.revision,
                      });
                    }}
                  >
                    Ta’sirini tekshirish
                  </button>
                  <button
                    onClick={() => {
                      setEditing(null);
                      setReason("");
                    }}
                  >
                    Bekor qilish
                  </button>
                </>
              ) : (
                <button
                  disabled={!!editing || !!data.blocked}
                  onClick={() => {
                    setEditing(q);
                    setReason("");
                    setMessage("");
                    setError("");
                  }}
                >
                  Kalitni tuzatish
                </button>
              )}
            </fieldset>
          );
        })}
      {data?.historyUnavailable && (
        <p role="alert">
          Kalit tarixi to‘liq olinmadi.{" "}
          <button disabled={busy} onClick={() => act()}>
            Tarixni qayta yuklash
          </button>
        </p>
      )}
      {data && data.history.length > 0 && (
        <details>
          <summary>Kalit o‘zgarishlari tarixi</summary>
          <ol>
            {data.history.map((item, i) => {
              const q = data.questions.find((q) => q.id === item.questionId);
              return (
                <li key={i}>
                  {item.status === "legacy" ? "Qayd etilgan" : "Tasdiqlangan"} —{" "}
                  {new Date(item.at).toLocaleString()} ·{" "}
                  {item.finishedAt && (
                    <>
                      Tugagan — {new Date(item.finishedAt).toLocaleString()}{" "}
                      ·{" "}
                    </>
                  )}
                  {item.version ? "V" + item.version : "Avvalgi tuzatish"} ·{" "}
                  {item.status === "done"
                    ? "Yakunlangan"
                    : item.status === "stale"
                      ? "To‘xtagan"
                      : item.status === "running"
                        ? "Hisoblanmoqda"
                        : "Eski yozuv"}
                  <p>
                    {q?.text} — {choices(q, item.before)} →{" "}
                    {choices(q, item.after)}
                  </p>
                  {!!item.copies?.length && (
                    <p>
                      Birga ko‘rilgan nusxalar —{" "}
                      {item.copies
                        .map(
                          (id) =>
                            data.questions.findIndex((q) => q.id === id) + 1,
                        )
                        .join(", ")}
                    </p>
                  )}
                  {item.reason && <p>{item.reason}</p>}
                  {item.count && <p>Urinishlar — {item.count}</p>}
                </li>
              );
            })}
          </ol>
        </details>
      )}
    </section>
  );
}
