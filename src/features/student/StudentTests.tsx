import {
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import { AttemptHistory } from "../../shared/AttemptHistory";
import {
  entrySchedule,
  questionCountLabel,
  testLabels,
  testTitleLabel,
} from "../../shared/testIdentity";
import { api } from "../../shared/api";
import {
  scoreLabels,
  type Result,
  type ScorePolicy,
} from "../../shared/scorePolicy";
import { analysisLabels, type AnalysisMode } from "../../shared/analysisMode";
import type { Attempt } from "./TakeTest";
import { kindLabels, type TestKind } from "../../shared/testKind";
import { StartDialog, TransferDialog } from "./StartDialog";
import { matchesPreview, type StartPreview } from "./startPreview";
import { studentEntry, type TransferPreview } from "./studentEntry";
import type { testWindow } from "./testWindow";

const noticeLabels = {
  result: "Yangi natija",
  grade: "Bahongiz o‘zgardi",
  source: "Yakuniy bahoga asos bo‘lgan urinish almashdi",
  history: "Avvalgi ball o‘zgardi — o‘zgarishlar tarixini oching",
  analysis: "Tahlil ochildi",
};
export interface StudentTest {
  notices?: (keyof typeof noticeLabels)[];
  noticesUnavailable?: boolean;
  testKind: TestKind;
  id: string;
  attemptId?: string;
  windowId?: string;
  title: string;
  groupName: string;
  groupId: string;
  questionCount?: number;
  duration: number;
  opensAt: string;
  closesAt: string;
  timingMode: "fixed" | "full";
  scorePolicy: ScorePolicy;
  analysisMode: AnalysisMode;
  permissionType?: "makeup" | "retake";
  permissionId?: string;
  expiresAt?: string;
  finalizing?: boolean;
  state:
    | "upcoming"
    | "open"
    | "resume"
    | "done"
    | "missed"
    | "unopened"
    | "unavailable"
    | "invalid";
  refreshInMs?: number;
}

const labels = {
  upcoming: "Hali ochilmagan",
  open: "Ochiq",
  resume: "Davom etmoqda",
  done: "Yakunlangan",
  missed: "Qatnashmagan",
  unopened: "Test ochilmagan",
  unavailable:
    "Urinish ma’lumotlarini tekshirib bo‘lmadi. O‘qituvchiga murojaat qiling.",
  invalid: "Test jadvalini o‘qituvchi bilan aniqlashtiring",
};

const permissionLabel = {
  makeup: "Kechikib topshirish",
  retake: "Qayta ishlash",
};
const actions = { open: "Boshlash", resume: "Davom ettirish", done: "Natija" };

async function readStartPreview(
  entry: ReturnType<typeof studentEntry>,
  path: string,
  test: StudentTest,
) {
  const reply = await entry.post(path + "&preview=1");
  if (!reply) return;
  const receivedAt = performance.now();
  const { response, data: preview } = reply;
  if (!response.ok)
    return { error: preview.error || "Test shartlarini olib bo‘lmadi." };
  if (preview.alreadyStarted)
    return {
      error: "Test allaqachon boshlangan. Ro‘yxatdan joriy urinishni oching.",
    };
  if (!matchesPreview(test, preview))
    return {
      error:
        "Test shartlari yoki ruxsat o‘zgardi. Yangilangan ro‘yxatni tekshiring.",
    };
  return { test, preview, receivedAt };
}

export function StudentTests({
  access,
  groupIds,
  tests,
  setTests,
  loadError,
  onRefresh,
  onStart,
}: {
  access: ReturnType<typeof testWindow>;
  groupIds: string[];
  tests: StudentTest[] | null;
  setTests: Dispatch<SetStateAction<StudentTest[] | null>>;
  loadError: string;
  onRefresh: () => void;
  onStart: (data: Attempt | Result, details: string) => void;
}) {
  const [entry] = useState(() => studentEntry(api));
  useEffect(() => entry.cancel, [entry]);
  const pending = useRef(false);
  const [progress, setProgress] = useState("");
  const [uncertain, setUncertain] = useState<string>();
  const busy = !!progress;
  const [review, setReview] = useState<{
    test: StudentTest;
    preview: StartPreview | TransferPreview;
    receivedAt: number;
  } | null>(null);
  const [error, setError] = useState("");
  const [version, setVersion] = useState(0);

  function refresh() {
    setVersion((v) => v + 1);
    onRefresh();
  }

  const identify = testLabels(tests?.map((t) => t.id) ?? [], [
    ...groupIds,
    ...(tests?.map((t) => t.groupId) ?? []),
  ]);

  async function start(
    test: StudentTest,
    action?: "result" | StartPreview | TransferPreview,
  ) {
    if (pending.current) return;
    pending.current = true;
    setReview(null);
    setProgress(
      typeof action === "object"
        ? "startRevision" in action
          ? "Test boshlanmoqda…"
          : "Test shu qurilmaga o‘tkazilmoqda…"
        : "Test tekshirilmoqda…",
    );
    setError("");
    let windowId: string | undefined;
    let keep = false;
    try {
      const details = identify(test.id, test);
      const path = `/api/student/attempt?testId=${test.id}`;
      if (test.state === "open" && !action) {
        const info = await readStartPreview(entry, path, test);
        if (!info) return;
        if ("error" in info) {
          setError(info.error);
          refresh();
          return;
        }
        if (uncertain === test.id) setUncertain(undefined);
        setReview(info);
        return;
      }
      if (action === "result" || test.state === "done") {
        if (!test.attemptId) {
          setError("Test holati o‘zgardi. Testlarni yangilang.");
          refresh();
          return;
        }
        const reply = await entry.post(path + "&result=1", {
          "X-Attempt-Id": test.attemptId,
        });
        if (!reply) return;
        const { response, data } = reply;
        if (
          response.ok &&
          data.finished &&
          data.testId === test.id &&
          data.attemptId === test.attemptId
        )
          return onStart(data, details);
        setError(data.error || "Natija mos kelmadi. Ro‘yxatni yangilang.");
        refresh();
        return;
      }
      const acquired = await access.acquire(test.id);
      if (!acquired) return;
      if ("error" in acquired) {
        setError(acquired.error);
        if (test.state === "open") refresh();
        return;
      }
      windowId = acquired.id;
      const result =
        typeof action === "object" && "startRevision" in action
          ? await entry.confirm(
              action,
              () => setProgress("Test boshlanganini tekshiryapmiz…"),
              windowId,
            )
          : await entry.resume(test, windowId, action);
      if (!result || !access.owns(windowId)) return;
      if ("transfer" in result) {
        setReview({
          test,
          preview: result.transfer,
          receivedAt: result.receivedAt,
        });
        return;
      }
      if ("data" in result) {
        keep = !("finished" in result.data);
        return onStart(result.data, details);
      }
      if (result.uncertain) setUncertain(test.id);
      setError(result.error);
      refresh();
    } catch {
      setError("Server bilan bog'lanib bo'lmadi");
      if (windowId) refresh();
    } finally {
      if (windowId && !keep && access.owns(windowId)) access.release();
      pending.current = false;
      setProgress("");
    }
  }

  const current = review
    ? tests?.find((test) => test.id === review.test.id)
    : undefined;
  function back(reload: boolean) {
    setReview(null);
    if (reload) refresh();
  }

  return (
    <div>
      <h2>Testlar</h2>
      <button
        disabled={busy}
        onClick={() => {
          setError("");
          refresh();
        }}
      >
        Testlarni yangilash
      </button>
      {progress && <p role="status">{progress}</p>}
      {error && <p role="alert">{error}</p>}
      {review &&
        ("startRevision" in review.preview ? (
          <StartDialog
            receivedAt={review.receivedAt}
            details={identify(review.test.id, review.test)}
            onBack={back}
            onConfirm={() => start(review.test, review.preview)}
            preview={review.preview}
            changed={!matchesPreview(current, review.preview)}
          />
        ) : (
          <TransferDialog
            receivedAt={review.receivedAt}
            details={identify(review.test.id, review.test)}
            onBack={back}
            onConfirm={() => start(review.test, review.preview)}
            title={testTitleLabel(review.test.title)}
            preview={review.preview}
            changed={
              current?.state !== "resume" ||
              current.attemptId !== review.preview.attemptId ||
              current.windowId !== review.test.windowId
            }
          />
        ))}
      {loadError && <p role="alert">{loadError}</p>}
      {!tests && !loadError && <p>Yuklanmoqda...</p>}
      {tests?.length === 0 && !loadError && <p>Hozircha test yo'q</p>}
      <ul>
        {tests?.map((test) => (
          <li key={test.id} style={{ overflowWrap: "anywhere" }}>
            <strong>{testTitleLabel(test.title)}</strong> ·{" "}
            {identify(test.id, test)}
            <div>{entrySchedule(test.opensAt, test.closesAt)}</div>
            {questionCountLabel(test.questionCount)} ·{" "}
            {kindLabels[test.testKind]},{" "}
            {test.finalizing
              ? "Yakunlanmoqda — oxirgi javoblar tekshirilmoqda"
              : labels[test.state]}
            {!!test.notices?.length && (
              <p role="status">
                <strong>
                  {test.notices.map((n) => noticeLabels[n]).join(" · ")}
                </strong>
              </p>
            )}
            {test.noticesUnavailable && (
              <p>Yangiliklarni tekshirib bo‘lmadi. Ro‘yxatni yangilang.</p>
            )}
            <div>
              Yakuniy baholash tartibi — {scoreLabels[test.scorePolicy]}
            </div>
            <div>
              Tahlil turi — {analysisLabels[test.analysisMode]}
              {test.analysisMode !== "closed" &&
                test.state !== "done" &&
                " (o‘qituvchi tasdiqlagach ochiladi)"}
            </div>
            {test.permissionType && test.expiresAt
              ? `${permissionLabel[test.permissionType]} uchun ${new Date(test.expiresAt).toLocaleString()} gacha boshlang. To‘liq vaqt`
              : test.timingMode === "full"
                ? "To'liq vaqt"
                : "Qat'iy yakunlash"}
            , {test.duration} daqiqa
            <br />
            {(test.state === "open" ||
              test.state === "resume" ||
              test.state === "done") && (
              <button aria-disabled={busy} onClick={() => start(test)}>
                {uncertain === test.id && test.state === "open"
                  ? "Holatni tekshirish"
                  : test.permissionType
                    ? permissionLabel[test.permissionType]
                    : test.finalizing
                      ? "Natijani tekshirish"
                      : actions[test.state]}
              </button>
            )}
            {test.state === "open" && test.attemptId && (
              <button disabled={busy} onClick={() => start(test, "result")}>
                Natija
              </button>
            )}
            {test.attemptId && (
              <AttemptHistory
                key={version + "-" + test.attemptId}
                testId={test.id}
                testLabel={`“${testTitleLabel(test.title)}” · ${identify(test.id, test)}`}
                attemptId={test.attemptId}
                onViewed={(kind) =>
                  setTests(
                    (list) =>
                      list?.map((row) =>
                        row.id !== test.id
                          ? row
                          : {
                              ...row,
                              notices: row.notices?.filter((n) =>
                                kind === "analysis"
                                  ? n !== "analysis"
                                  : n === "analysis" ||
                                    (kind !== "history" && n === "history"),
                              ),
                            },
                      ) ?? null,
                  )
                }
              />
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
