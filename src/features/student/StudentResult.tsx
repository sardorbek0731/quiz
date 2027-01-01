import { useState } from "react";
import { api } from "../../shared/api";
import { AttemptHistory } from "../../shared/AttemptHistory";
import {
  resultReceipt,
  type PublishedGrade,
  type Result,
  type StudentScores,
} from "../../shared/scorePolicy";
import { StudentAnalysis } from "./StudentAnalysis";
import { useResultView } from "../../shared/useResultView";

function attemptLabel(number: number | undefined, fallback: string) {
  return number ? `${number}-urinish` : fallback;
}

function Correction({
  grade,
  title,
}: {
  grade: Pick<PublishedGrade, "correction" | "total">;
  title: string;
}) {
  const change = grade.correction;
  if (!change) return null;
  const delta = change.after - change.before;
  return (
    <section aria-label="Natijadagi o‘zgarish">
      <strong>{title} qayta hisoblandi</strong>
      <p>
        Avvalgi ball — {change.before}/{grade.total}. Yangi ball —{" "}
        {change.after}/{grade.total} ({delta > 0 ? "+" : ""}
        {delta}). Javoblar kalitining {change.version}-versiyasi.
      </p>
    </section>
  );
}

export function FinalScore({
  data,
  published = false,
}: {
  data: StudentScores;
  published?: boolean;
}) {
  const {
    finalResult: final,
    previousResult: previous,
    adjustedResult: adjusted,
  } = data;
  const best = data.scorePolicy === "best";
  const source =
    final?.attemptId === data.attemptId
      ? "oxirgi urinish"
      : "avvalgi e’lon qilingan urinish";
  return (
    <section aria-label="Yakuniy natija">
      {data.finalUnavailable ? (
        <p role="status">
          Yakuniy ballni tekshirib bo‘lmadi. Keyinroq qayta tekshiring.
        </p>
      ) : (
        final && (
          <p>
            <strong>
              {published
                ? "Yakuniy baho"
                : "Hozirgi e’lon qilingan yakuniy baho"}{" "}
              — {final.score} / {final.total}
            </strong>{" "}
            ({attemptLabel(final.attemptNumber, source)})
          </p>
        )
      )}
      <p>
        {best
          ? "E’lon qilingan ballarning eng yuqorisi hisobga olinadi. Ballar teng bo‘lsa, avvalgi urinish tanlanadi."
          : "Oxirgi e’lon qilingan urinishning balli hisobga olinadi."}
      </p>
      {data.finalUnavailable && previous && (
        <p>
          Oxirgi tasdiqlangan ball — {previous.score} / {previous.total} (
          {attemptLabel(previous.attemptNumber, "avvalgi urinish")}).
        </p>
      )}
      {final && final.attemptId !== data.attemptId && (
        <Correction
          grade={final}
          title={attemptLabel(
            final.attemptNumber,
            "Yakuniy bahoga asos bo‘lgan urinish",
          )}
        />
      )}
      {adjusted && (
        <>
          <Correction
            grade={adjusted}
            title={attemptLabel(adjusted.attemptNumber, "Avvalgi urinish")}
          />
          <p>
            Kalit yangilangach, yakuniy baho e’lon qilingan ballar bo‘yicha
            qayta hisoblandi.
          </p>
        </>
      )}
      {previous &&
        previous.attemptId !== final?.attemptId &&
        previous.attemptId !== adjusted?.attemptId && (
          <Correction
            grade={previous}
            title={attemptLabel(
              previous.attemptNumber,
              "Oxirgi e’lon qilingan urinish",
            )}
          />
        )}
    </section>
  );
}

function waitingMessage(result: Result) {
  switch (result.waitingFor) {
    case "close": {
      const close = Date.parse(result.closesAt ?? "");
      return Number.isFinite(close)
        ? `Testga kirish ${new Date(close).toLocaleString("uz-UZ")} da yopiladi. Shundan keyin natijani tekshiring.`
        : "Testga kirish yopilgach natijani tekshiring.";
    }
    case "attempts":
      return "Testga kirish yopildi. Barcha boshlangan urinishlar baholanishi kutilmoqda.";
    case "manual":
      return "O‘qituvchi natijalarni e’lon qilgach, ballingiz ko‘rinadi.";
    case "retry":
      return "Natijaning e’lon holatini tekshirib bo‘lmadi. Qayta urinib ko‘ring.";
    default:
      return "Natija hali e’lon qilinmagan.";
  }
}

function ResultDetails({
  result,
  testLabel,
}: {
  result: Result;
  testLabel: string;
}) {
  const published = result.score !== null;
  const title = attemptLabel(result.attemptNumber, "Oxirgi urinish");
  return (
    <>
      {published ? (
        <>
          <p>
            Oxirgi urinish{result.attemptNumber && ` (${title})`} —{" "}
            {result.score} / {result.total}
          </p>
          <Correction grade={result} title={title} />
        </>
      ) : (
        <p role="status">
          {title} yakunlandi. {waitingMessage(result)}
        </p>
      )}
      <FinalScore data={result} published={published} />
      {!published &&
        result.previousResult &&
        result.finalResult &&
        result.waitingFor !== "retry" &&
        !resultReceipt(result) && (
          <p>
            Oxirgi e’lon qilingan natijani “Urinishlar tarixi” bo‘limida
            ko‘rishingiz mumkin.
          </p>
        )}
      {!published && result.finalResult && result.waitingFor !== "retry" && (
        <p>Bu urinish e’lon qilingach, yakuniy baho qayta hisoblanadi.</p>
      )}
      {published && result.analysis ? (
        <StudentAnalysis
          key={result.analysis.version}
          testId={result.testId}
          attemptId={result.attemptId}
          title={`${testLabel} · ${title}`}
          analysis={result.analysis}
        />
      ) : result.analysisMode === "closed" ? (
        <p>Ushbu testda javoblar tahlili mavjud emas.</p>
      ) : result.analysisMode && result.waitingFor !== "retry" ? (
        <p>
          {published
            ? "O‘qituvchi javoblar tahlilini hali ochmagan."
            : "Tahlil uchun avval ball e’lon qilinishi va o‘qituvchi tahlilni ochishi kerak."}
        </p>
      ) : null}
    </>
  );
}

export function StudentResult({
  initial,
  details,
  onBack,
}: {
  initial: Result;
  details: string;
  onBack: () => void;
}) {
  const [result, setResult] = useState(initial);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [historyVersion, setHistoryVersion] = useState(0);
  const [error, setError] = useState("");
  const { testId, attemptId, unconfirmed } = initial;
  const testLabel = `“${result.title}” · ${details}`;
  useResultView(testId, attemptId, "result", resultReceipt(result));

  async function refresh() {
    setRefreshing(true);
    setError("");
    try {
      const response = await api(
        `/api/student/attempt?testId=${testId}&result=1`,
        { method: "POST", headers: { "X-Attempt-Id": attemptId } },
      );
      const data = await response.json();
      if (
        !response.ok ||
        !data.finished ||
        data.testId !== testId ||
        data.attemptId !== attemptId
      ) {
        setError(data.error || "Natijani tekshirib bo‘lmadi.");
        return;
      }
      setResult(data);
      // Natija alohida yangilanganda eskirgan tarix sahifalarini aralashtirmaymiz.
      setHistoryVersion((version) => version + 1);
    } catch {
      setError("Server bilan bog‘lanib bo‘lmadi. Qayta urinib ko‘ring.");
    } finally {
      setRefreshing(false);
    }
  }

  return (
    <div>
      <h2>{result.title}</h2>
      <p>{details}</p>
      {initial.pendingAtClose && (
        <p role="alert">
          Bu brauzerda saqlangani tasdiqlanmagan tanlovlar qolgan edi. Test
          yakunlangan. Faqat server qabul qilgan javoblar hisoblandi.
        </p>
      )}
      {!!unconfirmed?.length && (
        <p role="alert">
          {unconfirmed.join(", ")}-
          {unconfirmed.length === 1 ? "savoldagi" : "savollardagi"} oxirgi
          tanlovingiz saqlangani tasdiqlanmadi. Baholashda serverda saqlangan
          javoblar ishlatildi.
        </p>
      )}
      <ResultDetails result={result} testLabel={testLabel} />
      <AttemptHistory
        key={historyVersion}
        testLabel={testLabel}
        testId={testId}
        attemptId={attemptId}
        resultView={{
          refreshing,
          onLoading: setLoadingHistory,
          onResult(updated) {
            setError("");
            setResult(updated);
          },
        }}
      />
      <button disabled={refreshing || loadingHistory} onClick={refresh}>
        {refreshing ? "Tekshirilmoqda..." : "Natijani yangilash"}
      </button>
      {error && <p role="alert">{error}</p>}
      <button onClick={onBack}>Orqaga</button>
    </div>
  );
}
