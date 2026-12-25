import { useEffect, useState } from "react";
import { api } from "../../shared/api";
import type { Attempt, Result } from "./TakeTest";

interface Test {
  id: string;
  title: string;
  groupName: string;
  duration: number;
  opensAt: string;
  closesAt: string;
  state: "upcoming" | "open" | "closed";
}

const labels = {
  upcoming: "Hali ochilmagan",
  open: "Ochiq",
  closed: "Yopilgan",
};

export function StudentTests({
  onStart,
}: {
  onStart: (data: Attempt | Result) => void;
}) {
  const [tests, setTests] = useState<Test[] | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    api("/api/student/tests")
      .then(async (response) => {
        if (!response.ok) throw new Error();
        setTests(await response.json());
      })
      .catch(() => setError("Testlarni yuklab bo'lmadi"));
  }, []);

  async function start(testId: string) {
    setError("");
    try {
      const response = await api(`/api/student/attempt?testId=${testId}`, {
        method: "POST",
      });
      const data = await response.json();
      if (response.ok) onStart(data);
      else setError(data.error);
    } catch {
      setError("Server bilan bog'lanib bo'lmadi");
    }
  }

  return (
    <div>
      <h2>Testlar</h2>
      {error && <p>{error}</p>}
      {!tests && !error && <p>Yuklanmoqda...</p>}
      {tests?.length === 0 && <p>Hozircha test yo'q</p>}
      <ul>
        {tests?.map((test) => (
          <li key={test.id}>
            <strong>{test.title}</strong> ({test.groupName}), {test.duration}{" "}
            daqiqa: {labels[test.state]}
            <br />
            {new Date(test.opensAt).toLocaleString()} dan{" "}
            {new Date(test.closesAt).toLocaleString()} gacha{" "}
            {test.state !== "upcoming" && (
              <button onClick={() => start(test.id)}>
                {test.state === "open" ? "Boshlash" : "Natija"}
              </button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
