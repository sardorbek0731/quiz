import { Fragment, useState } from "react";
import { api } from "./api";
import {
  resultReceipt,
  scoreLabels,
  type Result,
  type ScorePolicy,
} from "./scorePolicy";
import { AttemptReview } from "../features/teacher/AttemptReview";
import { StudentAnalysis } from "../features/student/StudentAnalysis";
import type { AvailableAnalysis } from "./analysisMode";
import { useResultView, type Receipt, type ViewKind } from "./useResultView";
import { ResultHistory } from "./ResultHistory";

const labels = {
  active: "Davom etmoqda",
  cancelled: "Urinish bekor qilingan",
  finalizing: "Yakunlanmoqda — oxirgi javoblar tekshirilmoqda",
  expired: "Vaqt tugagan, tekshirilmoqda",
  ungraded: "Bahosi aniqlanmagan",
  released: "E’lon qilingan",
  pending: "E’lon qilinishi kutilmoqda",
  unavailable: "E’lon holatini tekshirib bo‘lmadi. Tarixni yangilang.",
  unreleased: "E’lon qilinmay arxivlangan",
  unknown: "E’lon holati noma’lum",
};
interface Row {
  analysis?: AvailableAnalysis;
  attemptId: string;
  number: number | null;
  state: keyof typeof labels;
  score: number | null;
  total?: number;
  archiveId?: string;
  canReview?: boolean;
  startedAt?: string;
  submittedAt?: string;
  elapsedMs?: number | null;
  finishReason?: "manual" | "expired" | null;
}
interface History {
  cancelled?: boolean;
  result?: Result;
  receipt?: Receipt;
  items: Row[];
  count: number;
  scorePolicy: ScorePolicy;
  finalResult: { attemptId: string; score: number; total: number } | null;
  finalAttemptNumber?: number;
  finalUnavailable?: boolean;
  revision: string;
  nextCursor: string | null;
}
function duration(ms?: number | null) {
  if (ms == null) return "—";
  const seconds = Math.floor(ms / 1000);
  return Math.floor(seconds / 60) + " daq " + (seconds % 60) + " son";
}
function date(value?: string) {
  return value && Number.isFinite(Date.parse(value))
    ? new Date(value).toLocaleString()
    : "qayd yo‘q";
}

export function AttemptHistory({
  testId,
  testLabel,
  studentId,
  attemptId,
  resultView,
  onViewed,
}: {
  testId: string;
  testLabel?: string;
  studentId?: string;
  onViewed?: (kind: ViewKind) => void;
  attemptId: string;
  resultView?: {
    refreshing: boolean;
    onLoading: (loading: boolean) => void;
    onResult: (result: Result) => void;
  };
}) {
  const [data, setData] = useState<History | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const disabled = busy || resultView?.refreshing;
  useResultView(
    testId,
    attemptId,
    "result",
    !studentId &&
      !(data?.result && resultReceipt(data.result)) &&
      !data?.finalUnavailable &&
      data?.items.some(
        (item) =>
          item.attemptId === data.receipt?.resultId &&
          item.state === "released",
      )
      ? data?.receipt
      : undefined,
    onViewed,
  );
  const url = studentId
    ? `/api/teacher/history?testId=${testId}&studentId=${studentId}`
    : `/api/student/history?testId=${testId}`;
  async function load(previous?: History) {
    resultView?.onLoading(true);
    setBusy(true);
    setError("");
    setSelected(null);
    const page = previous
      ? "&" +
        new URLSearchParams({
          cursor: previous.nextCursor!,
          revision: previous.revision,
        })
      : "&confirmRelease=1" + (resultView ? "&withResult=1" : "");
    try {
      const response = await api(url + page, {
        method: previous ? "GET" : "POST",
        headers: { "X-Attempt-Id": attemptId },
      });
      const value = await response.json();
      if (!response.ok) {
        setData(null);
        setError(value.error || "Tarixni yuklab bo‘lmadi.");
      } else if (previous) {
        setData({
          ...previous,
          nextCursor: value.nextCursor,
          items: [...previous.items, ...value.items],
        });
      } else {
        if (resultView) {
          const result = value.result;
          if (
            !result?.finished ||
            result.testId !== testId ||
            result.attemptId !== attemptId
          ) {
            setData(null);
            setError("Natija o‘zgardi. Natijani yangilang.");
            return;
          }
          resultView.onResult(result);
        }
        setData(value);
      }
    } catch {
      setError("Tarixni yuklab bo‘lmadi. Qayta urinib ko‘ring.");
    } finally {
      setBusy(false);
      resultView?.onLoading(false);
    }
  }
  const final = data?.finalResult;
  return (
    <>
      <button
        type="button"
        disabled={disabled}
        aria-expanded={!!data}
        onClick={() => {
          if (data) {
            setData(null);
            setSelected(null);
            setError("");
          } else void load();
        }}
      >
        {data ? "Tarixni yopish" : "Urinishlar tarixi"}
      </button>
      {busy && <span role="status"> Tarix yuklanmoqda…</span>}
      {error && <p role="alert">{error}</p>}
      {data && (
        <section aria-label="Urinishlar tarixi">
          <h4>Urinishlar tarixi · {data.count} ta</h4>
          <p>Baholash tartibi — {scoreLabels[data.scorePolicy]}</p>
          {data.finalUnavailable ? (
            <p role="status">
              Yakuniy ballni tekshirib bo‘lmadi. Tarixni yangilang.
            </p>
          ) : final ? (
            <strong>
              {data.cancelled
                ? "Avvalgi yakuniy ball"
                : data.items[0]?.state === "released" || studentId
                  ? "Yakuniy natija"
                  : "Hozirgi e’lon qilingan yakuniy baho"}{" "}
              — {final.score} / {final.total}
              {data.finalAttemptNumber &&
                ` (${data.finalAttemptNumber}-urinish)`}
            </strong>
          ) : !studentId && data.items[0]?.state === "ungraded" ? (
            <p>Bahoni tekshirish kerak. O‘qituvchiga xabar bering.</p>
          ) : (
            <p>
              {data.cancelled
                ? "Yakuniy ball e’lon qilinmagan."
                : "Yakuniy ball hali e’lon qilinmagan."}
            </p>
          )}
          <div style={{ overflowX: "auto" }}>
            <table>
              <thead>
                <tr>
                  <th scope="col">Urinish</th>
                  <th scope="col">Ball</th>
                  {studentId && (
                    <>
                      <th scope="col">Sarflangan vaqt</th>
                      <th scope="col">Yakunlanishi</th>
                    </>
                  )}
                  <th scope="col">Holati</th>
                  {studentId && <th scope="col">Tafsilotlar</th>}
                </tr>
              </thead>
              <tbody>
                {data.items.map((item) => {
                  const title =
                    item.number === null
                      ? "Raqami noma’lum"
                      : item.number + "-urinish";
                  const open = item.attemptId === selected;
                  return (
                    <Fragment key={item.attemptId}>
                      <tr>
                        <th scope="row">{title}</th>
                        <td>
                          {item.score === null
                            ? "—"
                            : item.score + " / " + item.total}
                        </td>
                        {studentId && (
                          <>
                            <td>{duration(item.elapsedMs)}</td>
                            <td>
                              {item.finishReason === "manual"
                                ? "O‘zi topshirgan"
                                : item.finishReason === "expired"
                                  ? "Vaqt tugagan"
                                  : "—"}
                            </td>
                          </>
                        )}
                        <td>
                          {data.cancelled && item.state === "released"
                            ? "Avval e’lon qilingan"
                            : labels[item.state]}
                          {!data.finalUnavailable &&
                            item.attemptId === final?.attemptId && (
                              <strong>
                                {data.cancelled
                                  ? " · Avvalgi yakuniy ball"
                                  : " 🏆 Yakuniy natija"}
                              </strong>
                            )}
                          {!studentId &&
                            item.state === "released" &&
                            item.analysis && (
                              <StudentAnalysis
                                key={item.analysis.version}
                                testId={testId}
                                attemptId={item.attemptId}
                                title={
                                  testLabel ? `${testLabel} · ${title}` : title
                                }
                                analysis={item.analysis}
                                onViewed={onViewed}
                              />
                            )}
                        </td>
                        {studentId && (
                          <td>
                            {item.canReview && (
                              <button
                                type="button"
                                aria-expanded={open}
                                onClick={() =>
                                  setSelected(open ? null : item.attemptId)
                                }
                              >
                                {open
                                  ? "Yopish"
                                  : item.number === null
                                    ? "Urinishni ochish"
                                    : title + "ni ochish"}
                              </button>
                            )}
                          </td>
                        )}
                      </tr>
                      {studentId && open && (
                        <tr>
                          <td colSpan={6}>
                            <p>
                              Boshlangan — {date(item.startedAt)}. Yakunlangan —{" "}
                              {date(item.submittedAt)}.
                            </p>
                            <AttemptReview
                              attemptId={item.attemptId}
                              url={
                                url +
                                "&" +
                                new URLSearchParams({
                                  detail: "1",
                                  revision: data.revision,
                                  ...(item.archiveId && {
                                    archiveId: item.archiveId,
                                  }),
                                })
                              }
                            />
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
          {data.nextCursor !== null && (
            <button
              type="button"
              disabled={disabled}
              onClick={() => load(data)}
            >
              Oldingi urinishlarni yuklash
            </button>
          )}
          <ResultHistory
            key={data.revision}
            url={url}
            revision={data.revision}
            attemptId={attemptId}
            testId={testId}
            policy={data.scorePolicy}
            final={data.finalUnavailable ? null : data.finalResult}
            receipt={data.receipt}
            onViewed={onViewed}
          />
          <button type="button" disabled={disabled} onClick={() => load()}>
            Tarixni yangilash
          </button>
        </section>
      )}
    </>
  );
}
