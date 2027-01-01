import { useActionState, useEffect, useRef, useState } from "react";
import { signOut } from "firebase/auth";
import { groupLabels } from "../../shared/testIdentity";
import { creationRequest } from "../../shared/creationRequest";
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
  revision: number;
}

export function TeacherPage() {
  const { profile, user } = useAuth();
  const [groups, setGroups] = useState<Group[] | null>(null);
  const [loadError, setLoadError] = useState("");
  const changes = useRef(0);
  const [version, setVersion] = useState(0);
  const groupLabel = groupLabels(groups?.map((g) => g.id) ?? []);

  useEffect(() => {
    let active = true;
    const before = changes.current;
    api("/api/teacher/groups")
      .then(async (response) => {
        if (!response.ok) throw new Error();
        const data = await response.json();
        if (active && before === changes.current) {
          setGroups(data);
          setLoadError("");
        }
      })
      .catch(() => {
        if (active) setLoadError("Guruhlarni yuklab bo'lmadi");
      });
    return () => {
      active = false;
    };
  }, [version]);

  const [result, formAction, pending] = useActionState(
    async (
      _previous: { name: string; message: string },
      formData: FormData,
    ) => {
      const name = String(formData.get("name") ?? "").trim();
      if (!user || auth.currentUser !== user)
        return { name, message: "Tizimga qayta kiring." };
      const creation = creationRequest("group:" + user.uid + ":" + name, true);
      try {
        const response = await api("/api/teacher/groups", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name, requestId: creation.requestId }),
        });
        const data = await response.json();
        if (!response.ok) {
          if (response.status === 409) creation.finish();
          return { name, message: data.error || "Guruh yaratilmadi." };
        }
        if (
          !data.id ||
          !data.code ||
          !data.name ||
          typeof data.joinOpen !== "boolean"
        )
          throw Error();
        creation.finish();
        changes.current++;
        setGroups((current) =>
          current?.some((g) => g.id === data.id)
            ? current
            : [...(current ?? []), data as Group],
        );
        if (data.resumed) setVersion((v) => v + 1);
        return {
          name: "",
          message: data.resumed
            ? "Avval yaratilgan guruh topildi. Yangi nusxa ochilmadi."
            : "",
        };
      } catch {
        return {
          name,
          message:
            "Guruh yaratilgani tasdiqlanmadi. Shu nom bilan qayta urining.",
        };
      }
    },
    { name: "", message: "" },
  );

  const [updateError, setUpdateError] = useState("");

  const [updating, setUpdating] = useState(false);
  async function update(
    { id, name, code, joinOpen, revision }: Group,
    change: { joinOpen?: boolean; newCode?: boolean },
  ) {
    if (
      change.newCode &&
      !confirm(
        `${groupLabel(id, name)}\nEski kod ishlamay qoladi. Davom etasizmi?`,
      )
    )
      return;
    setUpdating(true);
    setUpdateError("");
    try {
      const actor = auth.currentUser;
      if (!actor || actor !== user) throw Error();
      const body = JSON.stringify({
        ...change,
        requestId: crypto.randomUUID(),
        revision,
        expectedCode: code,
        expectedOpen: joinOpen,
      });
      const send = async () => {
        const response = await api(`/api/teacher/group?id=${id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body,
          signal: AbortSignal.timeout(15000),
        });
        const data = await response.json();
        if (
          response.ok &&
          (data?.revision !== revision + 1 ||
            !data.code ||
            typeof data.joinOpen !== "boolean")
        )
          throw Error();
        return { response, data };
      };
      const { response, data } = await send().catch((error) => {
        if (!navigator.onLine || auth.currentUser !== actor) throw error;
        return send();
      });
      if (!response.ok) {
        setVersion((v) => v + 1);
        return setUpdateError(data.error);
      }
      changes.current++;
      setGroups(
        (current) =>
          current?.map((g) => (g.id === id ? { ...g, ...data } : g)) ?? null,
      );
    } catch {
      setVersion((v) => v + 1);
      setUpdateError("Server bilan bog'lanib bo'lmadi");
    } finally {
      setUpdating(false);
    }
  }

  return (
    <div>
      <h1>O'qituvchi paneli</h1>
      <p>{profile?.name}</p>

      <form action={formAction}>
        <input
          name="name"
          defaultValue={result.name}
          readOnly={pending}
          placeholder="Guruh nomi"
          maxLength={60}
          required
        />
        <button disabled={pending || !groups}>
          {pending ? "Yaratilmoqda..." : "Guruh yaratish"}
        </button>
      </form>
      {result.message && <p role="status">{result.message}</p>}

      <h2>Guruhlarim</h2>
      <button disabled={pending} onClick={() => setVersion((v) => v + 1)}>
        Guruhlarni yangilash
      </button>
      {updateError && <p>{updateError}</p>}
      {loadError && <p>{loadError}</p>}
      {!groups && !loadError && <p>Yuklanmoqda...</p>}
      <ul>
        {groups?.map((group) => (
          <li key={group.id} style={{ overflowWrap: "anywhere" }}>
            {groupLabel(group.id, group.name)}, kod:{" "}
            <strong>{group.code}</strong>
            <br />
            {group.joinOpen ? "Yozilish ochiq" : "Yozilish yopiq"}{" "}
            <button
              disabled={updating}
              onClick={() => update(group, { joinOpen: !group.joinOpen })}
            >
              {group.joinOpen ? "Yopish" : "Ochish"}
            </button>
            <button
              disabled={updating}
              onClick={() => update(group, { newCode: true })}
            >
              Kodni yangilash
            </button>
            <GroupMembers
              groupId={group.id}
              groupLabel={groupLabel(group.id, group.name)}
            />
          </li>
        ))}
      </ul>

      <QuestionBank />

      <TestManager groups={groups} />

      <ChangePassword />

      <button onClick={() => signOut(auth)}>Chiqish</button>
    </div>
  );
}
