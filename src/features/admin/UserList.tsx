import { useEffect, useState } from "react";
import { api } from "../../shared/api";

interface User {
  uid: string;
  name: string;
  login: string;
  role: "teacher" | "student";
  blocked: boolean;
  validSince: string;
  needsSync: boolean;
  unavailable: boolean;
}

export function UserList() {
  const [users, setUsers] = useState<User[] | null>(null);
  const [version, setVersion] = useState(0);
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [message, setMessage] = useState("");

  useEffect(() => {
    let active = true;
    api("/api/admin/users")
      .then(async (response) => {
        if (!response.ok) throw new Error();
        const data = await response.json();
        if (active) {
          setUsers(data);
          setLoadError("");
        }
      })
      .catch(() => {
        if (active) setLoadError("Ro‘yxatni yuklab bo‘lmadi.");
      })
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => {
      active = false;
    };
  }, [version]);

  async function change(
    user: User,
    action: "block" | "unblock" | "password" | "sync",
  ) {
    const label = {
      sync: "profildagi holatni yangilash",
      block: "bloklash",
      unblock: "blokdan chiqarish",
      password: "parolni tiklash",
    }[action];
    if (
      !confirm(
        `${user.name} (${user.login}) uchun ${label} amalini tasdiqlaysizmi?${action === "block" && user.role === "student" ? "\nFaol test vaqti to‘xtamaydi. Saqlangan javoblar qoladi." : ""}`,
      )
    )
      return;
    setBusy(true);
    setMessage("");
    try {
      const response = await api("/api/admin/users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          uid: user.uid,
          action,
          validSince: user.validSince,
        }),
      });
      const data = await response.json();
      if (!response.ok) setMessage(data.error ?? "Amal tasdiqlanmadi.");
      else if (data.warning) setMessage(data.warning);
      else if (action === "password") {
        setMessage(`${user.name} uchun yangi parol: ${data.password}`);
      }
    } catch {
      setMessage("Amal tasdiqlanmadi. Yangilangan holatni tekshiring.");
    }
    setVersion((v) => v + 1);
  }

  const retry = loadError && (
    <p role="alert">
      {loadError}{" "}
      <button onClick={() => setVersion((v) => v + 1)}>Qayta urinish</button>
    </p>
  );
  if (!users) return retry || <p>Yuklanmoqda...</p>;

  return (
    <div>
      {retry}
      {message && <p>{message}</p>}
      {(["teacher", "student"] as const).map((role) => {
        const list = users.filter((u) => u.role === role);
        return (
          <div key={role}>
            <h2>
              {role === "teacher" ? "O'qituvchilar" : "O'quvchilar"} (
              {list.length})
            </h2>
            <ul>
              {list.map((user) => (
                <li key={user.uid}>
                  {user.name} {user.login && `(${user.login})`}
                  {user.unavailable
                    ? ", akkaunt topilmadi"
                    : user.blocked && ", bloklangan"}{" "}
                  {user.needsSync && !user.unavailable && (
                    <button
                      disabled={busy || !!loadError}
                      onClick={() => change(user, "sync")}
                    >
                      Profildagi holatni yangilash
                    </button>
                  )}
                  <button
                    disabled={busy || user.unavailable || !!loadError}
                    onClick={() =>
                      change(user, user.blocked ? "unblock" : "block")
                    }
                  >
                    {user.blocked ? "Blokdan chiqarish" : "Bloklash"}
                  </button>
                  <button
                    disabled={busy || user.unavailable || !!loadError}
                    onClick={() => change(user, "password")}
                  >
                    Parolni tiklash
                  </button>
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </div>
  );
}
