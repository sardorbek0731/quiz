import { useEffect, useState } from "react";
import { api } from "../../shared/api";
import { TakeTest, type Attempt } from "./TakeTest";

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

export function StudentTests() {
  const [tests, setTests] = useState<Test[] | null>(null);
  const [error, setError] = useState("");

  const [attempt, setAttempt] = useState<Attempt | null>(null);

  async function start(testId: string) {
    setError("");
    try {
      const response = await api(`/api/student/attempt?testId=${testId}`, {
        method: "POST",
      });
      const data = await response.json();
      if (response.ok) setAttempt(data);
      else setError(data.error);
    } catch {
      setError("Server bilan bog'lanib bo'lmadi");
    }
  }

  useEffect(() => {
    api("/api/student/tests")
      .then(async (response) => {
        if (!response.ok) throw new Error();
        setTests(await response.json());
      })
      .catch(() => setError("Testlarni yuklab bo'lmadi"));
  }, []);

  if (attempt)
    return <TakeTest attempt={attempt} onExit={() => setAttempt(null)} />;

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
            {new Date(test.closesAt).toLocaleString()} gacha
            {test.state === "open" && (
              <button onClick={() => start(test.id)}>Boshlash</button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
