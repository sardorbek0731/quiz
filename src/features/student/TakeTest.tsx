import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../../shared/api";
import { pendingAnswers } from "./pendingAnswers";
import type { AvailableAnalysis } from "../../shared/analysisMode";
import {
  scoreLabels,
  type ScorePolicy,
  type PublishedGrade,
} from "../../shared/scorePolicy";

interface Scores {
  scorePolicy: ScorePolicy;
  finalResult: PublishedGrade | null;
  finalUnavailable?: boolean;
  previousResult?: PublishedGrade;
}

export function FinalScore({ data }: { data: Scores & { attemptId: string } }) {
  const { finalResult: final, previousResult: previous } = data;
  const other = previous && previous.attemptId !== final?.attemptId;
  return (
    <section aria-label="Yakuniy natija">
      {data.finalUnavailable && (
        <p role="status">
          Yakuniy ballni hozir hisoblab bo‘lmadi. Natijani keyinroq yangilang.
        </p>
      )}
      {final && (
        <p>
          <strong>
            Yakuniy natijangiz — {final.score} / {final.total}
          </strong>
          {final.attemptId !== data.attemptId &&
            " (avvalgi e’lon qilingan urinish)"}
        </p>
      )}
      <p>Yakuniy baholash tartibi — {scoreLabels[data.scorePolicy]}</p>
      {other && (
        <p>
          Oxirgi e’lon qilingan natija — {previous.score} / {previous.total}
        </p>
      )}
      {final?.attemptId !== data.attemptId && final?.correction && (
        <p>
          Yakuniy ball uchun tanlangan urinish qayta hisoblandi. Avvalgi ball —{" "}
          {final.correction.before}/{final.total}. Yangi ball —{" "}
          {final.correction.after}/{final.total}. O‘qituvchi izohi —{" "}
          {final.correction.reason}
        </p>
      )}
      {other && previous.correction && (
        <p>
          Oxirgi e’lon qilingan ball {previous.correction.before} dan{" "}
          {previous.correction.after} ga o‘zgardi. O‘qituvchi izohi —{" "}
          {previous.correction.reason}
        </p>
      )}
    </section>
  );
}

export interface Attempt extends Scores {
  attemptId: string;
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

export interface Result extends Scores {
  analysis?: AvailableAnalysis;
  attemptId: string;
  finished: true;
  testId: string;
  title: string;
  total: number;
  score: number | null;
  keyVersion?: number;
  correction?: PublishedGrade["correction"];
  waitingFor?: "close" | "attempts" | "manual" | "retry";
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
  const [buffer] = useState(() => pendingAnswers(attempt));
  const [answers, setAnswers] = useState(() => ({
    ...attempt.answers,
    ...buffer.restored,
  }));
  const [saving, setSaving] = useState(0);
  const [failed, setFailed] = useState(() => Object.keys(buffer.restored));
  const [finishError, setFinishError] = useState("");
  const [cancelled, setCancelled] = useState(false);
  const [moved, setMoved] = useState(false);
  const [stale, setStale] = useState(false);
  const stopped = stale || moved || cancelled;
  const unsaved = saving > 0 || failed.length > 0;
  useEffect(() => {
    if (stopped || !unsaved) {
      buffer.clear();
      return;
    }
    function warn(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = true;
    }
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [buffer, stopped, unsaved]);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const queue = useRef(Promise.resolve());

  const finish = useCallback(async () => {
    setFinishError("");
    try {
      const response = await api(
        `/api/student/attempt?testId=${attempt.testId}`,
        { method: "PATCH", headers: { "X-Attempt-Id": attempt.attemptId } },
      );
      if (response.status === 412) return setStale(true);
      if (response.status === 409) return setMoved(true);
      if (response.status === 404) return setCancelled(true);
      if (!response.ok) throw new Error();
      const data = await response.json();
      if (active.current && data.attemptId === attempt.attemptId) {
        buffer.clear();
        onFinish(data);
      }
    } catch {
      setFinishError("Yakunlab bo'lmadi, qayta urinib ko'ring");
    }
  }, [attempt.testId, attempt.attemptId, buffer, onFinish]);

  const end = useRef(0);

  // Serverdan qolgan vaqtni qayta so'raydi
  const sync = useCallback(async () => {
    const response = await api(
      `/api/student/attempt?testId=${attempt.testId}&sync=1`,
      {
        method: "POST",
        headers: { "X-Attempt-Id": attempt.attemptId },
      },
    );
    if (response.status === 412) return setStale(true);
    if (response.status === 409) return setMoved(true);
    if (response.status === 404) return setCancelled(true);
    if (!response.ok) throw new Error();
    const data = await response.json();
    if (!active.current) return;
    if (data.attemptId !== attempt.attemptId) return setStale(true);
    if ("finished" in data) {
      buffer.clear();
      return onFinish(data);
    }
    end.current = performance.now() + data.remaining;
    setFinishError("");
  }, [attempt.testId, attempt.attemptId, buffer, onFinish]);

  useEffect(() => {
    if (stopped) return;
    end.current = performance.now() + attempt.remaining;
    let last = performance.now();
    let syncing = false;

    const timer = setInterval(() => {
      const now = performance.now();
      const rest = Math.max(0, end.current - now);
      setLeft(rest);

      if (!syncing && now - last >= (rest < 60_000 ? 5000 : 30000)) {
        syncing = true;
        last = now;
        queue.current = queue.current
          .then(sync)
          .catch(() => setFinishError("Server bilan bog'lanib bo'lmadi"))
          .finally(() => {
            syncing = false;
          });
      }
    }, 500);
    return () => clearInterval(timer);
  }, [attempt, sync, stopped]);

  useEffect(() => {
    if (stopped) return;
    function onHide() {
      if (!document.hidden) return;
      api(`/api/student/leave?testId=${attempt.testId}`, {
        method: "POST",
        headers: { "X-Attempt-Id": attempt.attemptId },
        keepalive: true,
      }).catch(() => {});
    }
    document.addEventListener("visibilitychange", onHide);
    return () => document.removeEventListener("visibilitychange", onHide);
  }, [attempt.testId, attempt.attemptId, stopped]);

  // Javoblar navbat bilan yuboriladi, eski javob yangisini bosib ketmaydi
  const save = useCallback(
    (questionId: string, optionIds: string[]) => {
      setSaving((n) => n + 1);
      queue.current = queue.current.then(async () => {
        try {
          const response = await api(
            `/api/student/attempt?testId=${attempt.testId}`,
            {
              method: "PUT",
              headers: {
                "Content-Type": "application/json",
                "X-Attempt-Id": attempt.attemptId,
              },
              body: JSON.stringify({ questionId, optionIds }),
            },
          );
          if (response.status === 412) return setStale(true);
          if (response.status === 409) return setMoved(true);
          if (response.status === 404) return setCancelled(true);
          if (response.status === 410) {
            end.current = 0;
            setLeft(0);
            await sync();
            return;
          }
          if (!response.ok) throw new Error();
          buffer.confirm(questionId, optionIds);
          setFailed((ids) => ids.filter((id) => id !== questionId));
          setFinishError("");
        } catch {
          setFailed((ids) => [...new Set([...ids, questionId])]);
        } finally {
          setSaving((n) => n - 1);
        }
      });
    },
    [attempt.testId, attempt.attemptId, buffer, sync],
  );

  // Saqlanmagan javoblar har 5 soniyada va internet qaytganda qayta yuboriladi
  useEffect(() => {
    if (!failed.length || saving > 0 || stopped) return;
    const retry = () => failed.forEach((id) => save(id, answers[id]));
    const timer = setTimeout(retry, 5000);
    window.addEventListener("online", retry, { once: true });
    return () => {
      clearTimeout(timer);
      window.removeEventListener("online", retry);
    };
  }, [failed, saving, stopped, answers, save]);

  function choose(questionId: string, optionIds: string[]) {
    buffer.choose(questionId, optionIds);
    setAnswers((current) => ({ ...current, [questionId]: optionIds }));
    save(questionId, optionIds);
  }

  if (stale)
    return (
      <div>
        <p role="alert">
          Bu urinish o‘zgargan. Testni ro‘yxatdan qayta oching.
        </p>
        <button onClick={onExit}>Testlarga qaytish</button>
      </div>
    );
  if (cancelled) {
    return (
      <div>
        <p>Bu test o'qituvchi tomonidan to'xtatilgan.</p>
        <button onClick={onExit}>Orqaga</button>
      </div>
    );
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
      <FinalScore data={attempt} />
      <p>Diqqat: boshqa oynaga o'tishlar o'qituvchiga ko'rinadi.</p>
      <p>
        Qolgan vaqt: {Math.floor(seconds / 60)}:
        {String(seconds % 60).padStart(2, "0")}
      </p>
      {left === 0 && (
        <p role="status">Vaqt tugadi. Oxirgi javoblar tekshirilmoqda.</p>
      )}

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
            ? "Javob saqlanmadi. Sahifani yopmang, o'zi qayta yuboriladi."
            : "Saqlandi ✅"}
      </p>
      <button
        disabled={left === 0 || unsaved}
        onClick={() => confirm("Test yakunlansinmi?") && finish()}
      >
        Testni yakunlash
      </button>
      {finishError && <p>{finishError}</p>}
      <button disabled={unsaved} onClick={onExit}>
        Orqaga
      </button>
    </div>
  );
}
