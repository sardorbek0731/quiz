import { useActionState, useEffect, useRef, useState } from "react";
import { signOut } from "firebase/auth";
import { groupLabels } from "../../shared/testIdentity";
import { hasVisibleText } from "../../shared/identity";
import { creationRequest } from "../../shared/creationRequest";
import { api } from "../../shared/api";
import { auth } from "../../shared/firebase";
import { useAuth } from "../auth/authContext";
import { GroupMembers } from "./GroupMembers";
import { QuestionBank } from "./QuestionBank";
import { TestManager } from "./TestManager";
import { ChangePassword } from "../auth/ChangePassword";

interface Group {
  archived?: boolean;
  id: string;
  name: string;
  code: string;
  joinOpen: boolean;
  revision: number;
}

export function TeacherPage() {
  const { profile, user } = useAuth();
  const [groups, setGroups] = useState<Group[] | null>(null);
  const [archiveView, setArchiveView] = useState(false);
  const [rename, setRename] = useState<{
    id: string;
    revision: number;
    value: string;
  } | null>(null);
  const [loadError, setLoadError] = useState("");
  const changes = useRef(0);
  const [version, setVersion] = useState(0);
  const groupLabel = groupLabels(groups?.map((g) => g.id) ?? []);
  // Boshqa oynada arxivlangan guruh tahriri panelni qulflab qo‘ymasin.
  // Tiklanganda matn saqlanadi, yangi versiyani alohida tasdiqlash kerak.
  const editing =
    !archiveView && groups?.some((g) => !g.archived && g.id === rename?.id);

  useEffect(() => {
    let active = true;
    const before = changes.current;
    api("/api/teacher/groups")
      .then(async (response) => {
        if (!response.ok) throw new Error();
        const data = await response.json();
        if (active && before === changes.current) {
          if (!Array.isArray(data)) throw Error();
          setGroups(data);
          setRename((current) =>
            current && data.some((g) => g.id === current.id) ? current : null,
          );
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
      if (!hasVisibleText(name))
        return {
          name: "",
          message: "Guruh nomiga ko‘rinadigan matn kiriting.",
        };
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
        setArchiveView(!!data.archived);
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
    change:
      | { joinOpen: boolean }
      | { newCode: true }
      | { name: string }
      | { archived: boolean }
      | { confirmDelete: string },
  ) {
    if (updating) return;
    const deleting = "confirmDelete" in change;
    if (
      deleting &&
      !confirm(
        groupLabel(id, name) +
          "\nBo‘sh guruh butunlay o‘chirilsinmi? Uni tiklab bo‘lmaydi. A’zolar, testlar yoki tarix bo‘lsa, guruh arxivda qoladi.",
      )
    )
      return;
    if (
      "archived" in change &&
      !confirm(
        groupLabel(id, name) +
          "\n" +
          (change.archived
            ? "Guruh arxivlansinmi? Yozilish yopiladi, eski kod bekor bo‘ladi. A’zolar, testlar va natijalar saqlanadi."
            : "Guruh tiklansinmi? Yangi kod beriladi. Yozilish yopiq qoladi."),
      )
    )
      return;
    const newName = "name" in change ? change.name : undefined;
    if (
      "newCode" in change &&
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
      const requestId = crypto.randomUUID();
      const body = JSON.stringify({
        ...change,
        requestId,
        revision,
        expectedCode: code,
        expectedOpen: joinOpen,
      });
      const send = async () => {
        const response = await api(`/api/teacher/group?id=${id}`, {
          method: deleting ? "DELETE" : "PATCH",
          headers: { "Content-Type": "application/json" },
          body,
          signal: AbortSignal.timeout(15000),
        });
        const data = await response.json();
        if (
          response.ok &&
          (deleting
            ? data?.deleted !== id || data?.requestId !== requestId
            : data?.revision !== revision + 1 ||
              ("archived" in change &&
                (data.archived !== change.archived ||
                  data.joinOpen !== false ||
                  (change.archived && data.code === code))) ||
              (newName !== undefined &&
                (data.name !== newName ||
                  data.code !== code ||
                  data.joinOpen !== joinOpen)) ||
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
      if (deleting) {
        setGroups((current) => current?.filter((g) => g.id !== id) ?? null);
        return;
      }
      if (newName !== undefined) setRename(null);
      if ("archived" in change) setArchiveView(change.archived);
      setGroups(
        (current) =>
          current?.map((g) => (g.id === id ? { ...g, ...data } : g)) ?? null,
      );
    } catch {
      setVersion((v) => v + 1);
      setUpdateError(
        "O‘zgarish tasdiqlanmadi. Guruh holatini qayta tekshiring.",
      );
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
      <button
        disabled={pending || updating}
        onClick={() => setVersion((v) => v + 1)}
      >
        Guruhlarni yangilash
      </button>
      {updateError && <p role="alert">{updateError}</p>}
      {loadError && <p>{loadError}</p>}
      {!groups && !loadError && <p>Yuklanmoqda...</p>}
      <button
        disabled={!groups || updating || editing}
        onClick={() => setArchiveView(!archiveView)}
      >
        {archiveView ? "Faol guruhlar" : "Guruhlar arxivi"} (
        {groups?.filter((g) => !!g.archived !== archiveView).length ?? 0})
      </button>
      <h3>{archiveView ? "Arxivlangan guruhlar" : "Faol guruhlar"}</h3>
      <ul>
        {groups
          ?.filter((g) => !!g.archived === archiveView)
          .map((group) => (
            <li key={group.id} style={{ overflowWrap: "anywhere" }}>
              {groupLabel(group.id, group.name)}
              {!group.archived && (
                <>
                  , kod: <strong>{group.code}</strong>
                  {rename?.id === group.id ? (
                    <form
                      onSubmit={(event) => {
                        event.preventDefault();
                        const name = rename.value.trim();
                        if (
                          rename.revision === group.revision &&
                          hasVisibleText(name) &&
                          name !== group.name
                        )
                          void update(group, { name });
                      }}
                    >
                      <input
                        aria-label="Yangi guruh nomi"
                        value={rename.value}
                        maxLength={60}
                        disabled={updating}
                        onChange={(event) =>
                          setRename({ ...rename, value: event.target.value })
                        }
                      />
                      {rename.revision !== group.revision ? (
                        <button
                          type="button"
                          disabled={updating}
                          onClick={(event) => {
                            event.preventDefault();
                            setRename({ ...rename, revision: group.revision });
                            setUpdateError("");
                          }}
                        >
                          Joriy holatni tekshirdim, tahrirni davom ettirish
                        </button>
                      ) : (
                        <button
                          disabled={
                            updating ||
                            !hasVisibleText(rename.value) ||
                            rename.value.trim() === group.name
                          }
                        >
                          Nomni saqlash
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={updating}
                        onClick={() => {
                          setRename(null);
                          setUpdateError("");
                        }}
                      >
                        Bekor qilish
                      </button>
                      {!hasVisibleText(rename.value) && (
                        <p role="status">Ko‘rinadigan nom kiriting.</p>
                      )}
                    </form>
                  ) : (
                    <button
                      disabled={updating || editing}
                      onClick={() => {
                        setUpdateError("");
                        setRename({
                          id: group.id,
                          revision: group.revision,
                          value: hasVisibleText(group.name) ? group.name : "",
                        });
                      }}
                    >
                      Nomini o‘zgartirish
                    </button>
                  )}
                  <br />
                  {group.joinOpen ? "Yozilish ochiq" : "Yozilish yopiq"}{" "}
                  <button
                    disabled={updating || rename?.id === group.id}
                    onClick={() => update(group, { joinOpen: !group.joinOpen })}
                  >
                    {group.joinOpen ? "Yopish" : "Ochish"}
                  </button>
                  <button
                    disabled={updating || rename?.id === group.id}
                    onClick={() => update(group, { newCode: true })}
                  >
                    Kodni yangilash
                  </button>
                </>
              )}
              <button
                disabled={updating || editing}
                onClick={() => update(group, { archived: !group.archived })}
              >
                {group.archived ? "Guruhni tiklash" : "Guruhni arxivlash"}
              </button>
              {group.archived && (
                <button
                  disabled={updating}
                  onClick={() => update(group, { confirmDelete: group.id })}
                >
                  Bo‘sh guruhni butunlay o‘chirish
                </button>
              )}
              <GroupMembers
                readOnly={group.archived}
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
