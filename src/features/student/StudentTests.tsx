import { useEffect, useState } from "react";
import { api } from "../../shared/api";
import type { Attempt, Result } from "./TakeTest";

interface Test {
  id: string;
  attemptId?: string;
  title: string;
  groupName: string;
  duration: number;
  opensAt: string;
  closesAt: string;
  timingMode: "fixed" | "full";
  retake: boolean;
  state: "upcoming" | "open" | "resume" | "done" | "missed";
}

const labels = {
  upcoming: "Hali ochilmagan",
  open: "Ochiq",
  resume: "Davom etmoqda",
  done: "Yakunlangan",
  missed: "Qatnashmagan",
};

const actions = { open: "Boshlash", resume: "Davom ettirish", done: "Natija" };

interface Preview {
  availableMs: number;
  closesAt: string;
  timingMode: Test["timingMode"];
  retake: boolean;
}

function startMessage(title: string, preview: Preview) {
  const seconds = Math.ceil(preview.availableMs / 1000);
  const time = seconds >= 60 ? [Math.floor(seconds / 60) + " daqiqa"] : [];
  if (seconds % 60) time.push((seconds % 60) + " soniya");
  const note = preview.retake
    ? "Qayta ishlash uchun to'liq vaqt beriladi."
    : preview.timingMode === "full"
      ? "Kirish yopilgandan keyin ham davom eta olasiz."
      : `Test eng kechi ${new Date(preview.closesAt).toLocaleString()} da tugaydi. Kechroq boshlasangiz, vaqt qisqarishi mumkin.`;
  return `"${title}" boshlansinmi?\nHozir boshlasangiz, taxminan ${time.join(" ")} vaqtingiz bo'ladi.\n${note}`;
}

export function StudentTests({
  onStart,
}: {
  onStart: (data: Attempt | Result) => void;
}) {
  const [tests, setTests] = useState<Test[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [version, setVersion] = useState(0);

  useEffect(() => {
    let active = true;
    api("/api/student/tests")
      .then(async (response) => {
        if (!response.ok) throw new Error();
        const data = await response.json();
        if (active) setTests(data);
      })
      .catch(() => {
        if (active) setError("Testlarni yuklab bo'lmadi");
      });
    return () => {
      active = false;
    };
  }, [version]);

  async function start(test: Test) {
    setBusy(true);
    setError("");
    try {
      const path = `/api/student/attempt?testId=${test.id}`;
      const attemptId = test.attemptId;
      let revision: string | undefined;
      if (test.state === "open") {
        const response = await api(path + "&preview=1", { method: "POST" });
        const preview = await response.json();
        if (!response.ok) {
          setError(preview.error);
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
        if (!confirm(startMessage(test.title, preview))) return;
        revision = preview.startRevision;
      }
      if (!attemptId && !revision) {
        setError("Test holati o‘zgardi. Testlarni yangilang.");
        setVersion((v) => v + 1);
        return;
      }
      const query =
        test.state === "done" ? "&result=1" : attemptId ? "&resume=1" : "";
      const response = await api(path + query, {
        method: "POST",
        headers: attemptId
          ? { "X-Attempt-Id": attemptId }
          : { "X-Start-Revision": revision! },
      });
      const data = await response.json();
      if (response.ok) return onStart(data);
      setError(data.error);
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
          <li key={test.id}>
            <strong>{test.title}</strong> ({test.groupName}),{" "}
            {labels[test.state]}
            <br />
            {test.retake
              ? "Qayta ishlashga ruxsat berilgan"
              : test.timingMode === "full"
                ? "To'liq vaqt"
                : "Qat'iy yakunlash"}
            , {test.duration} daqiqa
            <br />
            {!test.retake && (
              <>
                Kirish {new Date(test.opensAt).toLocaleString()} dan{" "}
                {new Date(test.closesAt).toLocaleString()} gacha{" "}
              </>
            )}
            {test.state !== "upcoming" && test.state !== "missed" && (
              <button disabled={busy} onClick={() => start(test)}>
                {actions[test.state]}
              </button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
