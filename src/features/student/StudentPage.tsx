import { useActionState, useEffect, useState } from "react";
import { signOut } from "firebase/auth";
import { api } from "../../shared/api";
import { auth } from "../../shared/firebase";
import { useAuth } from "../auth/authContext";
import { StudentTests } from "./StudentTests";
import { TakeTest, type Attempt, type Result } from "./TakeTest";
import { ChangePassword } from "../auth/ChangePassword";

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
        <p>
          {result.score === null
            ? "Test yakunlandi. Natija hali e'lon qilinmagan."
            : `Natija: ${result.score} / ${result.total}`}
        </p>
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
