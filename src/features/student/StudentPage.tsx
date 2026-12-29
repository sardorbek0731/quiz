import { useActionState, useEffect, useState } from "react";
import { signOut } from "firebase/auth";
import { AttemptHistory } from "../../shared/AttemptHistory";
import { api } from "../../shared/api";
import { auth } from "../../shared/firebase";
import { useAuth } from "../auth/authContext";
import { StudentTests } from "./StudentTests";
import { StudentAnalysis } from "./StudentAnalysis";
import { FinalScore, TakeTest, type Attempt, type Result } from "./TakeTest";
import { ChangePassword } from "../auth/ChangePassword";

const waitingMessages = {
  close: "Testga kirish hali ochiq. Natijani kirish yopilgach tekshiring.",
  attempts: "Barcha boshlangan urinishlar baholangach natijangiz ko'rinadi.",
  manual: "O'qituvchi natijalarni e'lon qilgach ballingiz ko'rinadi.",
  retry:
    "Javoblaringiz saqlandi. Natijani hozir tekshirib bo'lmadi. Qayta urinib ko'ring.",
};

function RefreshResult({
  testId,
  attemptId,
  onResult,
}: {
  testId: string;
  attemptId: string;
  onResult: (result: Result) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function refresh() {
    setBusy(true);
    setError("");
    try {
      const response = await api(
        `/api/student/attempt?testId=${testId}&result=1`,
        { method: "POST", headers: { "X-Attempt-Id": attemptId } },
      );
      const data = await response.json();
      if (response.ok && data.finished) onResult(data);
      else setError(data.error || "Natija hozircha tayyor emas.");
    } catch {
      setError("Server bilan bog'lanib bo'lmadi");
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <button disabled={busy} onClick={refresh}>
        {busy ? "Tekshirilmoqda..." : "Natijani yangilash"}
      </button>
      {error && <p role="alert">{error}</p>}
    </>
  );
}

interface Group {
  id: string;
  name: string;
  status: "pending" | "approved";
}

export function StudentPage() {
  const { profile } = useAuth();
  const [groups, setGroups] = useState<Group[] | null>(null);
  const [loadError, setLoadError] = useState("");
  const [version, setVersion] = useState(0);
  const [attempt, setAttempt] = useState<Attempt | null>(null);
  const [result, setResult] = useState<Result | null>(null);

  useEffect(() => {
    api("/api/student/groups")
      .then(async (response) => {
        if (!response.ok) throw new Error();
        setGroups(await response.json());
        setLoadError("");
      })
      .catch(() => setLoadError("Guruhlarni yuklab bo'lmadi"));
  }, [version]);

  const [error, formAction, pending] = useActionState(
    async (_error: string, formData: FormData) => {
      try {
        const response = await api("/api/student/groups", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ code: formData.get("code") }),
        });
        if (!response.ok) {
          const data = (await response.json()) as { error: string };
          return data.error;
        }
        setVersion((v) => v + 1);
        return "";
      } catch {
        return "Server bilan bog'lanib bo'lmadi";
      }
    },
    "",
  );

  if (result) {
    return (
      <div>
        <h2>{result.title}</h2>
        {!!result.unconfirmed?.length && (
          <p role="alert">
            {result.unconfirmed.join(", ")}-
            {result.unconfirmed.length === 1 ? "savoldagi" : "savollardagi"}{" "}
            oxirgi tanlovingiz saqlangani tasdiqlanmadi. Baholashda serverda
            saqlangan javoblar ishlatildi.
          </p>
        )}
        <FinalScore data={result} />
        <p>
          {result.score === null
            ? "Test yakunlandi. " +
              (result.waitingFor
                ? waitingMessages[result.waitingFor]
                : "Natija hali e'lon qilinmagan.")
            : `Oxirgi urinishingiz — ${result.score} / ${result.total}`}
        </p>
        {result.score !== null && result.correction && (
          <section aria-label="Natijadagi o‘zgarish">
            <h3>Oxirgi urinishingiz qayta hisoblandi</h3>
            <p>
              Avvalgi ball — {result.correction.before}/{result.total}. Yangi
              ball — {result.correction.after}/{result.total} (
              {result.correction.after > result.correction.before ? "+" : ""}
              {result.correction.after - result.correction.before}).
            </p>
            <p>Javoblar kalitining {result.correction.version}-versiyasi</p>
          </section>
        )}
        {result.score !== null && result.analysis && (
          <StudentAnalysis
            key={result.analysis.version}
            testId={result.testId}
            attemptId={result.attemptId}
            title="Oxirgi urinish"
            analysis={result.analysis}
          />
        )}
        <AttemptHistory
          key={[
            result.attemptId,
            result.analysis?.mode,
            result.keyVersion,
            result.score,
            result.finalResult?.attemptId,
            result.finalResult?.keyVersion,
          ].join("-")}
          testId={result.testId}
          attemptId={result.attemptId}
        />
        <RefreshResult
          testId={result.testId}
          attemptId={result.attemptId}
          onResult={(updated) =>
            setResult((current) =>
              current === result
                ? { ...updated, unconfirmed: current.unconfirmed }
                : current,
            )
          }
        />
        <button
          onClick={() => {
            setResult(null);
            setAttempt(null);
          }}
        >
          Orqaga
        </button>
      </div>
    );
  }
  if (attempt) {
    return (
      <TakeTest
        key={attempt.attemptId}
        attempt={attempt}
        onExit={() => setAttempt(null)}
        onFinish={setResult}
      />
    );
  }

  return (
    <div>
      <h1>O'quvchi paneli</h1>
      <p>{profile?.name}</p>

      <form action={formAction}>
        <input name="code" placeholder="Guruh kodi" maxLength={6} required />
        <button disabled={pending}>
          {pending ? "Kutilmoqda..." : "Guruhga yozilish"}
        </button>
      </form>
      {error && <p>{error}</p>}

      <h2>Guruhlarim</h2>
      <button onClick={() => setVersion((v) => v + 1)}>Yangilash</button>
      {loadError && <p>{loadError}</p>}
      {!groups && !loadError && <p>Yuklanmoqda...</p>}
      {groups?.length === 0 && <p>Siz hali hech bir guruhda emassiz</p>}
      <ul>
        {groups?.map((group) => (
          <li key={group.id}>
            {group.name}:{" "}
            {group.status === "approved" ? "Tasdiqlangan ✅" : "Kutilmoqda ⏳"}
          </li>
        ))}
      </ul>

      <StudentTests
        onStart={(data) =>
          "finished" in data ? setResult(data) : setAttempt(data)
        }
      />

      <ChangePassword />

      <button onClick={() => signOut(auth)}>Chiqish</button>
    </div>
  );
}
