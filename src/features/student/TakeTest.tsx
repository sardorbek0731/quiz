import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../../shared/api";
import { attemptRequests, type ReadAttempt } from "./attemptRequests";
import { watchAttempt } from "./attemptSchedule";
import { pendingAnswers } from "./pendingAnswers";
import type { AvailableAnalysis } from "../../shared/analysisMode";
import {
  scoreLabels,
  type ScorePolicy,
  type PublishedGrade,
} from "../../shared/scorePolicy";

const connectionError = "Server bilan bog'lanib bo'lmadi";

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
          {final.correction.after}/{final.total}.
        </p>
      )}
      {other && previous.correction && (
        <p>
          Oxirgi e’lon qilingan ball {previous.correction.before} dan{" "}
          {previous.correction.after} ga o‘zgardi.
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
  answerRevisions: Record<string, string>;
  questions: {
    id: string;
    text: string;
    type: "single" | "multiple";
    options: { id: string; text: string }[];
  }[];
}

export interface Result extends Scores {
  unconfirmed?: number[];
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
  const [view, setView] = useState(buffer.view);
  const { answers, waiting, conflicts } = view;
  const [finishing, setFinishing] = useState(false);
  const [remoteChange, setRemoteChange] = useState(false);
  const [saving, setSaving] = useState(0);
  const [finishError, setFinishError] = useState("");
  const [cancelled, setCancelled] = useState(false);
  const [moved, setMoved] = useState(false);
  const [stale, setStale] = useState(false);
  const stopped = stale || moved || cancelled;
  const hasConflict = Object.keys(conflicts).length > 0;
  const unsaved = saving > 0 || waiting.length > 0 || hasConflict;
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
  const [requests] = useState(() => attemptRequests(api));
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      requests.cancel();
    };
  }, [requests]);

  const end = useRef(0);
  const closed = useRef(false);
  const version = useRef<string | undefined>(undefined);

  // Versiya faqat barcha savollar bo‘yicha olingan nusxaga tegishli.
  const sync = useCallback(
    async (read: ReadAttempt, questionId?: string) => {
      const known = !questionId && version.current;
      const { response, data } = await read(
        `/api/student/attempt?testId=${attempt.testId}&sync=1`,
        {
          method: "POST",
          headers: {
            "X-Attempt-Id": attempt.attemptId,
            ...(known && { "X-Attempt-Version": known }),
          },
        },
      );
      if (response.status === 412) return setStale(true);
      if (response.status === 409) return setMoved(true);
      if (response.status === 404) return setCancelled(true);
      if (data.code === "GRADE_REVIEW") return setFinishError(data.error);
      if (!response.ok) throw new Error();
      if (!active.current) return;
      if (data.attemptId !== attempt.attemptId) return setStale(true);
      if ("finished" in data) {
        const pending = buffer.view();
        const unconfirmed = attempt.questions.flatMap(({ id }, index) =>
          pending.waiting.includes(id) || pending.conflicts[id]
            ? [index + 1]
            : [],
        );
        buffer.clear();
        return onFinish({ ...data, unconfirmed });
      }
      if (!questionId) {
        end.current = performance.now() + data.remaining;
        if (data.remaining > 0) closed.current = false;
        setLeft(data.remaining);
      }
      setFinishError((message) => (message === connectionError ? "" : message));
      if (data.answers && data.answerRevisions) {
        const previous = buffer.view();
        buffer.sync(data, questionId);
        if (!questionId) version.current = data.attemptVersion;
        const current = buffer.view();
        if (
          attempt.questions.some(
            ({ id }) =>
              !previous.waiting.includes(id) &&
              previous.answerRevisions[id] !== current.answerRevisions[id],
          )
        )
          setRemoteChange(true);
        setView(current);
      }
    },
    [attempt, buffer, onFinish],
  );

  async function finish() {
    setFinishing(true);
    setFinishError("");
    try {
      await requests.run("finish", async (read) => {
        const { response, data } = await read(
          `/api/student/attempt?testId=${attempt.testId}`,
          {
            method: "PATCH",
            headers: {
              "Content-Type": "application/json",
              "X-Attempt-Id": attempt.attemptId,
            },
            body: JSON.stringify({ answerRevisions: view.answerRevisions }),
          },
        );
        if (response.status === 412) return setStale(true);
        if (response.status === 404) return setCancelled(true);
        if (data.code === "GRADE_REVIEW") return setFinishError(data.error);
        if (response.status === 409) {
          if (data.code !== "ANSWER_CHANGED") return setMoved(true);
          version.current = undefined;
          await sync(read);
          setFinishError(
            "Javoblar boshqa oynada o‘zgargan. Ularni tekshirib, qayta yakunlang.",
          );
          return;
        }
        if (!response.ok) throw new Error();
        if (active.current && data.attemptId === attempt.attemptId) {
          buffer.clear();
          onFinish(data);
        }
      });
    } catch {
      setFinishError("Yakunlab bo'lmadi, qayta urinib ko'ring");
    } finally {
      setFinishing(false);
    }
  }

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

  // Shu savolning eski tasdig‘ini kutmasdan eng yangi tanlovni yuboramiz.
  const save = useCallback(
    (questionId: string) => {
      if (!navigator.onLine || closed.current) return Promise.resolve();
      setSaving((n) => n + 1);
      // To‘qnashuvda server shu so‘rovni qayta tekshirguncha kutamiz.
      // Yangi tanlov avvalgi tasdiqni kutmaydi.
      const timeout = Math.min(
        8000,
        Math.max(3000, (end.current - performance.now()) / 2),
      );
      return requests
        .run(
          questionId,
          async (read) => {
            for (let pass = 0; pass < 2; pass++) {
              if (!active.current) return;
              const change = buffer.prepare(questionId);
              if (!change) return;
              const { response, data } = await read(
                `/api/student/attempt?testId=${attempt.testId}`,
                {
                  method: "PUT",
                  headers: {
                    "Content-Type": "application/json",
                    "X-Attempt-Id": attempt.attemptId,
                  },
                  body: JSON.stringify(change),
                },
                {
                  changeId: change.changeId,
                  remaining: end.current - performance.now(),
                },
              );
              if (response.status === 412) return setStale(true);
              if (response.status === 404) return setCancelled(true);
              if (response.status === 409) {
                if (data.code !== "ANSWER_CHANGED") return setMoved(true);
                // O'zimizning yo'qolgan tasdiq bo'lsa, so'nggi tanlovni darhol yuboramiz.
                await sync(read, questionId);
                continue;
              }
              if (response.status === 410) {
                closed.current = true;
                end.current = 0;
                setLeft(0);
                return;
              }
              if (!response.ok || data.revision !== change.changeId) return;
              buffer.confirm(change);
              setFinishError("");
              return;
            }
          },
          timeout,
        )
        .catch(() => {
          // Tasdiqsiz tanlov navbatda qoladi.
        })
        .finally(() => {
          setView(buffer.view());
          setSaving((n) => n - 1);
        });
    },
    [attempt.testId, attempt.attemptId, buffer, requests, sync],
  );

  useEffect(() => {
    if (stopped) {
      requests.cancel();
      return;
    }
    end.current = performance.now() + attempt.remaining;
    return watchAttempt({
      remaining: () => end.current - performance.now(),
      display: setLeft,
      replay(urgent) {
        const ids = buffer.view().waiting;
        if (ids.length && !closed.current)
          void requests.replay(ids, save, urgent);
      },
      sync: () =>
        requests.run("sync", sync).catch(() => {
          setFinishError(connectionError);
          return true;
        }),
    });
  }, [attempt.remaining, buffer, requests, save, sync, stopped]);

  function choose(questionId: string, optionIds: string[]) {
    buffer.choose(questionId, optionIds);
    setView(buffer.view());
    save(questionId);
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

      {remoteChange && (
        <p role="status">
          Boshqa oynada saqlangan javoblar yangilandi. Yakunlashdan oldin
          tekshiring.
        </p>
      )}
      {attempt.questions.map((question, index) => (
        <fieldset key={question.id} disabled={left === 0 || finishing}>
          <legend>
            {index + 1}-savol
            {waiting.includes(question.id) && " — saqlanishi tasdiqlanmagan"}
          </legend>
          <p>{question.text}</p>
          {question.options.map((option) => {
            const selected = answers[question.id] ?? [];
            return (
              <label key={option.id} style={{ display: "block" }}>
                <input
                  type={question.type === "single" ? "radio" : "checkbox"}
                  name={question.id}
                  disabled={!!conflicts[question.id]}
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
          {conflicts[question.id] && (
            <div role="alert">
              <p>
                Bu savolga boshqa oynada ham javob berilgan. Yuqorida shu
                oynadagi tanlovingiz ko‘rsatilgan.
              </p>
              <p>
                Saqlangan javob —{" "}
                {question.options
                  .filter((option) =>
                    conflicts[question.id].includes(option.id),
                  )
                  .map((option) => option.text)
                  .join(", ") || "Javob belgilanmagan"}
              </p>
              <button
                onClick={() => {
                  buffer.useServer(question.id);
                  setView(buffer.view());
                }}
              >
                Saqlangan javobni qoldirish
              </button>
              <button
                onClick={() => {
                  buffer.keepLocal(question.id);
                  setView(buffer.view());
                  save(question.id);
                }}
              >
                Shu oynadagi tanlovni saqlash
              </button>
            </div>
          )}
        </fieldset>
      ))}

      <p role="status">
        {waiting.length > 0 && (
          <>
            {waiting.length} ta javob uchun tasdiq kutilmoqda.{" "}
            {saving === 0 &&
              left > 0 &&
              "Sahifani yopmang, javoblar qayta yuboriladi."}
          </>
        )}
        {!waiting.length && saving > 0 && "Saqlanmoqda..."}
        {!unsaved && "Saqlandi ✅"}
        {hasConflict &&
          " Javoblar farq qilgan savollarda tanlovingizni tasdiqlang."}
      </p>
      <button
        disabled={left === 0 || unsaved || finishing}
        onClick={() => confirm("Test yakunlansinmi?") && finish()}
      >
        Testni yakunlash
      </button>
      {finishError && <p>{finishError}</p>}
      <button disabled={unsaved || finishing} onClick={onExit}>
        Orqaga
      </button>
    </div>
  );
}
