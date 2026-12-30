import { useActionState, useCallback, useEffect, useState } from "react";
import { signOut } from "firebase/auth";
import type { Result } from "../../shared/scorePolicy";
import { groupLabels } from "../../shared/testIdentity";
import { api } from "../../shared/api";
import { auth } from "../../shared/firebase";
import { useAuth } from "../auth/authContext";
import { StudentTests } from "./StudentTests";
import { StudentResult } from "./StudentResult";
import { TakeTest, type Attempt } from "./TakeTest";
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
  const [selected, setSelected] = useState<{
    data: Attempt | Result;
    details: string;
  } | null>(null);
  // Guruhlar kech yuklanganda TakeTest taymeri qayta boshlanmasin.
  const finish = useCallback((result: Result) => {
    setSelected((current) =>
      current &&
      current.data.testId === result.testId &&
      current.data.attemptId === result.attemptId
        ? { ...current, data: result }
        : current,
    );
  }, []);
  const groupIds = groups?.map((g) => g.id) ?? [];
  const groupLabel = groupLabels(groupIds);

  useEffect(() => {
    let active = true;
    api("/api/student/groups")
      .then(async (response) => {
        if (!response.ok) throw new Error();
        const data = await response.json();
        if (!active) return;
        setGroups(data);
        setLoadError("");
      })
      .catch(() => {
        if (active) setLoadError("Guruhlarni yuklab bo'lmadi");
      });
    return () => {
      active = false;
    };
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

  if (selected) {
    const { data, details } = selected;
    return "finished" in data ? (
      <StudentResult
        key={data.attemptId}
        initial={data}
        details={details}
        onBack={() => setSelected(null)}
      />
    ) : (
      <TakeTest
        key={data.attemptId}
        attempt={data}
        details={details}
        onExit={() => setSelected(null)}
        onFinish={finish}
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
          <li key={group.id} style={{ overflowWrap: "anywhere" }}>
            {groupLabel(group.id, group.name)} ·{" "}
            {group.status === "approved" ? "Tasdiqlangan ✅" : "Kutilmoqda ⏳"}
          </li>
        ))}
      </ul>

      <StudentTests
        groupIds={groupIds}
        onStart={(data, details) => setSelected({ data, details })}
      />

      <ChangePassword />

      <button onClick={() => signOut(auth)}>Chiqish</button>
    </div>
  );
}
