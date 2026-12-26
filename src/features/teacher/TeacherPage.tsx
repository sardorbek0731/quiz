import { useActionState, useEffect, useState } from "react";
import { signOut } from "firebase/auth";
import { api } from "../../shared/api";
import { auth } from "../../shared/firebase";
import { useAuth } from "../auth/authContext";
import { GroupMembers } from "./GroupMembers";
import { QuestionBank } from "./QuestionBank";
import { TestManager } from "./TestManager";
import { ChangePassword } from "../auth/ChangePassword";

interface Group {
  id: string;
  name: string;
  code: string;
  joinOpen: boolean;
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

  const [updateError, setUpdateError] = useState("");

  async function update(
    id: string,
    change: { joinOpen?: boolean; newCode?: boolean },
  ) {
    if (change.newCode && !confirm("Eski kod ishlamay qoladi. Davom etasizmi?"))
      return;
    setUpdateError("");
    try {
      const response = await api(`/api/teacher/group?id=${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(change),
      });
      const data = await response.json();
      if (!response.ok) return setUpdateError(data.error);
      setGroups(
        (current) =>
          current?.map((g) => (g.id === id ? { ...g, ...data } : g)) ?? null,
      );
    } catch {
      setUpdateError("Server bilan bog'lanib bo'lmadi");
    }
  }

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
      {updateError && <p>{updateError}</p>}
      {loadError && <p>{loadError}</p>}
      {!groups && !loadError && <p>Yuklanmoqda...</p>}
      <ul>
        {groups?.map((group) => (
          <li key={group.id}>
            {group.name}, kod: <strong>{group.code}</strong>
            <br />
            {group.joinOpen ? "Yozilish ochiq" : "Yozilish yopiq"}{" "}
            <button
              onClick={() => update(group.id, { joinOpen: !group.joinOpen })}
            >
              {group.joinOpen ? "Yopish" : "Ochish"}
            </button>
            <button onClick={() => update(group.id, { newCode: true })}>
              Kodni yangilash
            </button>
            <GroupMembers groupId={group.id} />
          </li>
        ))}
      </ul>

      <QuestionBank />

      <TestManager />

      <ChangePassword />

      <button onClick={() => signOut(auth)}>Chiqish</button>
    </div>
  );
}
