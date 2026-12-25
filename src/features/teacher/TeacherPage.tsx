import { useActionState, useEffect, useState } from "react";
import { signOut } from "firebase/auth";
import { api } from "../../shared/api";
import { auth } from "../../shared/firebase";
import { useAuth } from "../auth/authContext";
import { GroupMembers } from "./GroupMembers";
import { QuestionBank } from "./QuestionBank";
import { TestManager } from "./TestManager";

interface Group {
  id: string;
  name: string;
  code: string;
}

export function TeacherPage() {
  const { profile } = useAuth();
  const [groups, setGroups] = useState<Group[] | null>(null);
  const [loadError, setLoadError] = useState("");

  useEffect(() => {
    api("/api/teacher/groups")
      .then(async (response) => {
        if (!response.ok) throw new Error();
        setGroups(await response.json());
      })
      .catch(() => setLoadError("Guruhlarni yuklab bo'lmadi"));
  }, []);

  const [error, formAction, pending] = useActionState(
    async (_error: string, formData: FormData) => {
      try {
        const response = await api("/api/teacher/groups", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: formData.get("name") }),
        });
        const data = await response.json();
        if (!response.ok) return String(data.error);

        setGroups((current) => [...(current ?? []), data as Group]);
        return "";
      } catch {
        return "Server bilan bog'lanib bo'lmadi";
      }
    },
    "",
  );

  return (
    <div>
      <h1>O'qituvchi paneli</h1>
      <p>{profile?.name}</p>

      <form action={formAction}>
        <input name="name" placeholder="Guruh nomi" maxLength={60} required />
        <button disabled={pending || !groups}>
          {pending ? "Yaratilmoqda..." : "Guruh yaratish"}
        </button>
      </form>
      {error && <p>{error}</p>}

      <h2>Guruhlarim</h2>
      {loadError && <p>{loadError}</p>}
      {!groups && !loadError && <p>Yuklanmoqda...</p>}
      <ul>
        {groups?.map((group) => (
          <li key={group.id}>
            {group.name}, kod: <strong>{group.code}</strong>
            <GroupMembers groupId={group.id} />
          </li>
        ))}
      </ul>

      <QuestionBank />

      <TestManager />

      <button onClick={() => signOut(auth)}>Chiqish</button>
    </div>
  );
}
