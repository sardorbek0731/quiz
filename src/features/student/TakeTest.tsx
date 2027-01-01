import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../../shared/api";
import { attemptRequests, type ReadAttempt } from "./attemptRequests";
import { watchAttempt } from "./attemptSchedule";
import type { pendingAnswers } from "./pendingAnswers";
import type { Result, StudentScores } from "../../shared/scorePolicy";
import { FinalScore } from "./StudentResult";
import { answerSummary } from "./answerSummary";
import { FinishDialog } from "./FinishDialog";

const connectionError = "Server bilan bog'lanib bo'lmadi";

function validResult(data: Result, attempt: Attempt) {
  return (
    data?.finished === true &&
    data.attemptId === attempt.attemptId &&
    data.testId === attempt.testId &&
    data.total === attempt.questions.length &&
    (data.score === null || Number.isFinite(data.score))
  );
}

export interface Attempt extends StudentScores {
  testId: string;
  windowId: string;
  deviceSession?: string;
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

export function TakeTest({
  tracker,
  buffer,
  attempt,
  details,
  onExit,
  onStopped,
  onFinish,
}: {
  tracker: ReturnType<typeof import("./leaveTracker").leaveTracker>;
  buffer: ReturnType<typeof pendingAnswers>;
  attempt: Attempt;
  details: string;
  onExit: () => void;
  onStopped: () => void;
  onFinish: (result: Result) => void;
}) {
  const [left, setLeft] = useState(attempt.remaining);
  const [offline, setOffline] = useState(!navigator.onLine);
  useEffect(() => {
    const update = () => setOffline(!navigator.onLine);
    window.addEventListener("offline", update);
    window.addEventListener("online", update);
    return () => {
      window.removeEventListener("offline", update);
      window.removeEventListener("online", update);
    };
  }, []);
  const [view, setView] = useState(buffer.view);
  const [review, setReview] = useState(false);
  const questions = useRef<(HTMLFieldSetElement | null)[]>([]);
  const { answers, waiting, conflicts } = view;
  const [submission, setSubmission] = useState<"idle" | "sending" | "checking">(
    "idle",
  );
  const finishing = submission !== "idle";
  const [remoteChange, setRemoteChange] = useState(false);
  const [saving, setSaving] = useState(0);
  const [finishError, setFinishError] = useState("");
  const [cancelled, setCancelled] = useState(false);
  const [moved, setMoved] = useState(false);
  const [otherWindow, setOtherWindow] = useState(false);
  const [stale, setStale] = useState(false);
  const stopped = stale || moved || cancelled || otherWindow;
  const hasConflict = Object.keys(conflicts).length > 0;
  const unsaved = saving > 0 || waiting.length > 0 || hasConflict;
  useEffect(() => {
    if (otherWindow || moved) return;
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
  }, [buffer, stopped, unsaved, otherWindow, moved]);
  const headers = useRef({
    "X-Attempt-Id": attempt.attemptId,
    "X-Attempt-Window": attempt.windowId,
  });
  const recovery = useRef<string | undefined>(undefined);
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
  const gradingAt = useRef(0);
  const waitForGrade = useCallback((response: Response) => {
    const wait = Number(response.headers.get("X-Grading-Wait-Ms"));
    gradingAt.current =
      performance.now() +
      (Number.isFinite(wait) && wait > 0 ? Math.min(wait, 11000) : 1000);
    end.current = 0;
    setLeft(0);
    setReview(false);
    setFinishError("");
  }, []);
  const version = useRef<string | undefined>(undefined);

  // Versiya faqat barcha savollar bo‘yicha olingan nusxaga tegishli.
  const sync = useCallback(
    async (read: ReadAttempt, questionId?: string) => {
      gradingAt.current = 0;
      const next = recovery.current;
      const known = !questionId && !next && version.current;
      const { response, data } = await read(
        `/api/student/attempt?testId=${attempt.testId}&sync=1` +
          (next ? "&checkFinish=1" : ""),
        {
          method: "POST",
          headers: {
            ...headers.current,
            ...(next && {
              "X-Previous-Window": headers.current["X-Attempt-Window"],
              "X-Attempt-Window": next,
            }),
            ...(known && { "X-Attempt-Version": known }),
          },
        },
      );
      if (response.status === 412) return setStale(true);
      if (data.code === "WINDOW_CHANGED") return setOtherWindow(true);
      if (data.code === "DEVICE_CHANGED") return setMoved(true);
      if (response.status === 404) return setCancelled(true);
      if (
        response.status === 425 &&
        data.code === "FINALIZING" &&
        data.attemptId === attempt.attemptId
      )
        return waitForGrade(response);
      if (data.code === "GRADE_REVIEW") {
        if (next) {
          recovery.current = undefined;
          setSubmission("idle");
        }
        return setFinishError(data.error);
      }
      if (!response.ok) throw new Error();
      if (!active.current) return;
      if (data.attemptId !== attempt.attemptId) throw new Error();
      if ("finished" in data) {
        if (!validResult(data, attempt)) throw new Error();
        return onFinish({ ...data, ...buffer.complete() });
      }
      if (!Number.isFinite(data.remaining) || data.remaining < 0)
        throw new Error();
      if (data.remaining === 0) return waitForGrade(response);
      if (next) {
        if (
          data.testId !== attempt.testId ||
          data.windowId !== next ||
          !data.answers ||
          !data.answerRevisions ||
          !data.remaining
        )
          throw new Error();
        headers.current["X-Attempt-Window"] = next;
        recovery.current = undefined;
        setSubmission("idle");
        setFinishError(
          "Test hali faol. Javoblarni tekshirib, qayta yakunlashingiz mumkin.",
        );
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
        ) {
          setReview(false);
          setRemoteChange(true);
        }
        setView(current);
      }
    },
    [attempt, buffer, headers, onFinish, waitForGrade],
  );

  async function finish() {
    if (!review || finishing || !navigator.onLine || unsaved || !canEdit())
      return;
    setReview(false);
    const snapshot = buffer.view();
    if (
      snapshot.waiting.length ||
      Object.keys(snapshot.conflicts).length ||
      attempt.questions.some(
        ({ id }) => snapshot.answerRevisions[id] !== view.answerRevisions[id],
      )
    )
      return;
    setSubmission("sending");
    setFinishError("");
    try {
      await requests.run("finish", async (read) => {
        const { response, data } = await read(
          `/api/student/attempt?testId=${attempt.testId}`,
          {
            method: "PATCH",
            headers: {
              "Content-Type": "application/json",
              ...headers.current,
            },
            body: JSON.stringify({ answerRevisions: view.answerRevisions }),
          },
        );
        if (response.status === 412) return setStale(true);
        if (data.code === "WINDOW_CHANGED") return setOtherWindow(true);
        if (data.code === "DEVICE_CHANGED") return setMoved(true);
        if (response.status === 404) return setCancelled(true);
        if (
          response.status === 425 &&
          data.code === "FINALIZING" &&
          data.attemptId === attempt.attemptId
        )
          return waitForGrade(response);
        if (data.code === "GRADE_REVIEW") return setFinishError(data.error);
        if (response.status === 409 && data.code === "ANSWER_CHANGED") {
          version.current = undefined;
          await sync(read);
          if (gradingAt.current) return;
          setFinishError(
            "Javoblar boshqa oynada o‘zgargan. Ularni tekshirib, qayta yakunlang.",
          );
          return;
        }
        if (
          !response.ok &&
          response.status < 500 &&
          ![408, 425, 429].includes(response.status)
        )
          return setFinishError(data.error || "Server yakunlashni rad etdi.");
        if (!response.ok || !validResult(data, attempt)) throw new Error();
        if (active.current) {
          buffer.clear();
          onFinish(data);
        }
      });
    } catch {
      // PATCH takrorlanmaydi. Faol urinishda eski so‘rov kechikib kelsa,
      // yangi oyna raqami uni javoblarni tahrirlashdan oldin to‘xtatadi.
      recovery.current = crypto.randomUUID();
      setSubmission("checking");
      version.current = undefined;
      setFinishError(
        "Yakunlash tasdig‘i kelmadi. Test holati avtomatik tekshirilmoqda.",
      );
    } finally {
      if (!recovery.current) setSubmission("idle");
    }
  }

  const counter = useRef({
    windowId: attempt.windowId,
    value: 0,
    exited: false,
  });
  const record = useCallback(
    (kind: "hidden" | "exit") => {
      if (
        stopped ||
        !active.current ||
        closed.current ||
        performance.now() >= end.current
      )
        return;
      const windowId = headers.current["X-Attempt-Window"];
      if (counter.current.windowId !== windowId)
        counter.current = { windowId, value: 0, exited: false };
      if (counter.current.exited) return;
      counter.current.exited = kind === "exit";
      tracker.record({
        testId: attempt.testId,
        attemptId: attempt.attemptId,
        windowId,
        sequence: ++counter.current.value,
        kind,
      });
    },
    [attempt.testId, attempt.attemptId, stopped, tracker],
  );
  useEffect(() => {
    if (stopped) return;
    let hidden = document.hidden;
    function change() {
      if (!hidden && document.hidden) record("hidden");
      hidden = document.hidden;
    }
    function hide() {
      if (!hidden) record("hidden");
      hidden = true;
    }
    document.addEventListener("visibilitychange", change);
    window.addEventListener("pagehide", hide, true);
    return () => {
      document.removeEventListener("visibilitychange", change);
      window.removeEventListener("pagehide", hide, true);
    };
  }, [record, stopped]);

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
                    ...headers.current,
                  },
                  body: JSON.stringify(change),
                },
                {
                  changeId: change.changeId,
                  remaining: end.current - performance.now(),
                },
              );
              if (response.status === 412) return setStale(true);
              if (data.code === "WINDOW_CHANGED") return setOtherWindow(true);
              if (data.code === "DEVICE_CHANGED") return setMoved(true);
              if (response.status === 404) return setCancelled(true);
              if (response.status === 409 && data.code === "ANSWER_CHANGED") {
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
    [attempt.testId, buffer, headers, requests, sync],
  );

  useEffect(() => {
    if (stopped) {
      requests.cancel();
      onStopped();
      return;
    }
    end.current = performance.now() + attempt.remaining;
    return watchAttempt({
      remaining: () => end.current - performance.now(),
      display(ms) {
        if (!ms) setReview(false);
        setLeft(ms);
      },
      replay(urgent) {
        const ids = buffer.view().waiting;
        if (ids.length && !closed.current)
          void requests.replay(ids, save, urgent);
      },
      recovering: () => !!recovery.current,
      gradingAt: () => gradingAt.current,
      sync: () =>
        requests.run("sync", sync).catch((error) => {
          if (!recovery.current) setFinishError(connectionError);
          throw error;
        }),
    });
  }, [attempt.remaining, buffer, requests, save, sync, stopped, onStopped]);

  // Taymer ekranda yangilanishidan oldingi oxirgi yarim soniyani ham tekshiramiz.
  const canEdit = useCallback(
    () => !closed.current && performance.now() < end.current,
    [],
  );
  function choose(questionId: string, optionIds: string[]) {
    if (!canEdit()) return;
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

  if (moved || otherWindow) {
    return (
      <div>
        <p role="alert">
          {otherWindow
            ? "Bu test boshqa oynada ochilgan. O‘sha oynada davom eting."
            : "Bu test boshqa qurilmada ochilgan. Bu yerdan javob yuborish to‘xtatildi."}
        </p>
        {(waiting.length > 0 || hasConflict) && (
          <p>
            Bu oynada tasdiqlanmagan tanlovlar bor. Ularni tekshirish uchun
            oynani yopmay, testni shu yerdan qayta oching. Faqat serverda
            saqlangan javoblar hisoblanadi.
          </p>
        )}
        <button onClick={onExit}>Orqaga</button>
      </div>
    );
  }

  const seconds = Math.ceil(left / 1000);
  const time =
    Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
  const summary = answerSummary(attempt.questions, answers, waiting, conflicts);
  const blocked = left === 0 || unsaved || finishing;

  return (
    <div
      style={{ userSelect: "none" }}
      onCopy={(e) => e.preventDefault()}
      onCut={(e) => e.preventDefault()}
      onContextMenu={(e) => e.preventDefault()}
    >
      <h2>{attempt.title}</h2>
      <p>{details}</p>
      <FinalScore data={attempt} />
      {offline && (
        <p role="alert">
          Internet uzildi. {left > 0 ? "Vaqt davom etmoqda." : "Vaqt tugadi."}{" "}
          Oynani yopmang. Aloqa tiklanganda javoblar avtomatik tekshiriladi.
          Faqat server qabul qilgan javoblar hisoblanadi.
        </p>
      )}
      <p role="status">
        Saqlangan javoblar — {summary.saved}. Tasdiqlanmagan tanlovlar —{" "}
        {summary.pending}.
      </p>
      <p>
        Oyna yashirilishi va «Orqaga» orqali chiqishlar o‘qituvchiga ko‘rinadi.
        Bu hisob bahoga ta’sir qilmaydi.
      </p>
      <p>Qolgan vaqt: {time}</p>
      {left === 0 && (
        <p role="status">
          Vaqt tugadi. Oxirgi javoblaringiz tekshirilmoqda. Natija oynasi
          avtomatik ochiladi.
        </p>
      )}

      {remoteChange && (
        <p role="status">
          Boshqa oynada saqlangan javoblar yangilandi. Yakunlashdan oldin
          tekshiring.
        </p>
      )}
      {attempt.questions.map((question, index) => (
        <fieldset
          key={question.id}
          disabled={left === 0 || finishing}
          ref={(node) => {
            questions.current[index] = node;
          }}
          tabIndex={-1}
        >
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
                Shu oynadagi tanlovingiz serverdagi javobdan farq qiladi. Qaysi
                birini saqlashni tanlang.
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
                  if (!canEdit()) return;
                  buffer.useServer(question.id);
                  setView(buffer.view());
                }}
              >
                Saqlangan javobni qoldirish
              </button>
              <button
                onClick={() => {
                  if (!canEdit()) return;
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

      {unsaved && !view.durable && (
        <p role="alert">
          Brauzerda zaxira nusxa saqlanmadi. «Saqlandi» yozuvi chiqquncha oynani
          yopmang va sahifani yangilamang.
        </p>
      )}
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
        {!unsaved &&
          (summary.saved ? "Saqlandi ✅" : "Hozircha javob belgilanmagan.")}
        {hasConflict &&
          " Javoblar farq qilgan savollarda tanlovingizni tasdiqlang."}
      </p>
      <button
        disabled={offline || blocked}
        onClick={() => {
          if (canEdit()) setReview(true);
        }}
      >
        Testni yakunlash
      </button>
      {review && !blocked && (
        <FinishDialog
          title={attempt.title}
          details={details}
          time={time}
          summary={summary}
          offline={offline}
          onConfirm={finish}
          onBack={(position) => {
            setReview(false);
            if (position) {
              const target = questions.current[position - 1];
              target?.focus({ preventScroll: true });
              target?.scrollIntoView({ block: "center" });
            }
          }}
        />
      )}
      {finishing && !finishError && <p role="status">Test yakunlanmoqda…</p>}
      {finishError && <p role="alert">{finishError}</p>}
      <button
        disabled={unsaved || submission === "sending"}
        onClick={() => {
          if (!finishing) record("exit");
          onExit();
        }}
      >
        Orqaga
      </button>
    </div>
  );
}
