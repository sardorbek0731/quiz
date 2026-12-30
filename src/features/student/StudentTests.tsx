import { useEffect, useState } from "react";
import { AttemptHistory } from "../../shared/AttemptHistory";
import {
  entrySchedule,
  questionCountLabel,
  testLabels,
} from "../../shared/testIdentity";
import { api } from "../../shared/api";
import { scheduleTestRefresh } from "../../shared/testRefresh";
import {
  scoreLabels,
  type Result,
  type ScorePolicy,
} from "../../shared/scorePolicy";
import { analysisLabels, type AnalysisMode } from "../../shared/analysisMode";
import type { Attempt } from "./TakeTest";
import { kindLabels, type TestKind } from "../../shared/testKind";

const noticeLabels = {
  result: "Yangi natija",
  grade: "Bahongiz o‘zgardi",
  source: "Yakuniy bahoga asos bo‘lgan urinish almashdi",
  history: "Avvalgi ball o‘zgardi — o‘zgarishlar tarixini oching",
  analysis: "Tahlil ochildi",
};
interface Test {
  notices?: (keyof typeof noticeLabels)[];
  noticesUnavailable?: boolean;
  testKind: TestKind;
  id: string;
  attemptId?: string;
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
  invalid: "Test jadvalini o‘qituvchi bilan aniqlashtiring",
};

const permissionLabel = {
  makeup: "Kechikib topshirish",
  retake: "Qayta ishlash",
};
const actions = { open: "Boshlash", resume: "Davom ettirish", done: "Natija" };

interface Preview {
  availableMs: number;
  closesAt: string;
  timingMode: Test["timingMode"];
  scorePolicy: ScorePolicy;
  permissionType?: Test["permissionType"];
  expiresAt?: string;
}

function startMessage(test: Test, details: string, preview: Preview) {
  const seconds = Math.ceil(preview.availableMs / 1000);
  const time = seconds >= 60 ? [Math.floor(seconds / 60) + " daqiqa"] : [];
  if (seconds % 60) time.push((seconds % 60) + " soniya");
  const note =
    preview.permissionType && preview.expiresAt
      ? `${permissionLabel[preview.permissionType]} uchun bir martalik ruxsat ishlatiladi. ${new Date(preview.expiresAt).toLocaleString()} gacha boshlasangiz, to‘liq vaqt beriladi.`
      : preview.timingMode === "full"
        ? "Kirish yopilgandan keyin ham davom eta olasiz."
        : `Test eng kechi ${new Date(preview.closesAt).toLocaleString()} da tugaydi. Kechroq boshlasangiz, vaqt qisqarishi mumkin.`;
  const retake =
    preview.permissionType === "retake"
      ? "\nFaqat e’lon qilingan ballar hisobga olinadi. Hali e’lon qilinmagan urinish arxivga o‘tadi va hisobga kirmaydi."
      : "";
  return `"${test.title}" boshlansinmi?\n${details}\n${questionCountLabel(test.questionCount)}\nHozir boshlasangiz, taxminan ${time.join(" ")} vaqtingiz bo'ladi.\n${note}\nYakuniy baholash tartibi — ${scoreLabels[preview.scorePolicy]}.${retake}`;
}

export function StudentTests({
  groupIds,
  onStart,
}: {
  groupIds: string[];
  onStart: (data: Attempt | Result, details: string) => void;
}) {
  const [tests, setTests] = useState<Test[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [version, setVersion] = useState(0);
  const [clockVersion, setClockVersion] = useState(0);

  useEffect(() => {
    let active = true;
    let cancel: (() => void) | undefined;
    api("/api/student/tests?confirmRelease=1", { method: "POST" })
      .then(async (response) => {
        if (!response.ok) throw new Error();
        const data = await response.json();
        if (!active) return;
        setTests(data);
        cancel = scheduleTestRefresh(data, () => setClockVersion((v) => v + 1));
      })
      .catch(() => {
        if (active) setError("Testlarni yuklab bo'lmadi");
      });
    return () => {
      active = false;
      cancel?.();
    };
  }, [version, clockVersion]);

  const identify = testLabels(tests?.map((t) => t.id) ?? [], [
    ...groupIds,
    ...(tests?.map((t) => t.groupId) ?? []),
  ]);

  async function start(test: Test, resultOnly = false) {
    setBusy(true);
    setError("");
    try {
      const details = identify(test.id, test);
      const path = `/api/student/attempt?testId=${test.id}`;
      const starting = test.state === "open" && !resultOnly;
      const attemptId = starting ? undefined : test.attemptId;
      let revision: string | undefined;
      if (starting) {
        const response = await api(path + "&preview=1", { method: "POST" });
        const preview = await response.json();
        if (!response.ok) {
          setError(preview.error);
          setVersion((v) => v + 1);
          return;
        }
        if (preview.permissionId !== test.permissionId) {
          setError(
            "Ruxsat o‘zgardi yoki muddati tugadi. Yangilangan ro‘yxatni tekshiring.",
          );
          setVersion((v) => v + 1);
          return;
        }
        if (preview.alreadyStarted) {
          setError(
            "Test allaqachon boshlangan. Ro‘yxatdan joriy urinishni oching.",
          );
          setVersion((v) => v + 1);
          return;
        }
        if (!confirm(startMessage(test, details, preview))) return;
        revision = preview.startRevision;
      }
      if (!attemptId && !revision) {
        setError("Test holati o‘zgardi. Testlarni yangilang.");
        setVersion((v) => v + 1);
        return;
      }
      const query =
        resultOnly || test.state === "done"
          ? "&result=1"
          : attemptId
            ? "&resume=1"
            : "";
      const response = await api(path + query, {
        method: "POST",
        headers: attemptId
          ? { "X-Attempt-Id": attemptId }
          : { "X-Start-Revision": revision! },
      });
      const data = await response.json();
      if (response.ok && data.testId === test.id) return onStart(data, details);
      setError(data.error || "Test mos kelmadi. Ro‘yxatni yangilang.");
      setVersion((v) => v + 1);
    } catch {
      setError("Server bilan bog'lanib bo'lmadi");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <h2>Testlar</h2>
      <button
        disabled={busy}
        onClick={() => {
          setError("");
          setVersion((v) => v + 1);
        }}
      >
        Testlarni yangilash
      </button>
      {error && <p>{error}</p>}
      {!tests && !error && <p>Yuklanmoqda...</p>}
      {tests?.length === 0 && <p>Hozircha test yo'q</p>}
      <ul>
        {tests?.map((test) => (
          <li key={test.id} style={{ overflowWrap: "anywhere" }}>
            <strong>{test.title}</strong> · {identify(test.id, test)}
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
              <button disabled={busy} onClick={() => start(test)}>
                {test.permissionType
                  ? permissionLabel[test.permissionType]
                  : test.finalizing
                    ? "Natijani tekshirish"
                    : actions[test.state]}
              </button>
            )}
            {test.state === "open" && test.attemptId && (
              <button disabled={busy} onClick={() => start(test, true)}>
                Natija
              </button>
            )}
            {test.attemptId && (
              <AttemptHistory
                key={version + "-" + test.attemptId}
                testId={test.id}
                testLabel={`“${test.title}” · ${identify(test.id, test)}`}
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
