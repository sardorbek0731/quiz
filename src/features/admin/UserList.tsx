import { useEffect, useState } from "react";
import { api } from "../../shared/api";

interface User {
  uid: string;
  name: string;
  login: string;
  role: "teacher" | "student";
  blocked: boolean;
}

export function UserList() {
  const [users, setUsers] = useState<User[] | null>(null);
  const [version, setVersion] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  useEffect(() => {
    api("/api/admin/users")
      .then(async (response) => {
        if (!response.ok) throw new Error();
        setUsers(await response.json());
      })
      .catch(() => setMessage("Ro'yxatni yuklab bo'lmadi"));
  }, [version]);

  async function change(user: User, action: "block" | "unblock" | "password") {
    if (!confirm(`${user.name}: amalni tasdiqlaysizmi?`)) return;
    setBusy(true);
    setMessage("");
    try {
      const response = await api("/api/admin/users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ uid: user.uid, action }),
      });
      if (!response.ok) throw new Error();
      if (action === "password") {
        const data = (await response.json()) as { password: string };
        setMessage(`${user.name} uchun yangi parol: ${data.password}`);
      }
    } catch {
      setMessage("Amal bajarilmadi");
    }
    setVersion((v) => v + 1);
    setBusy(false);
  }

  if (!users) return <p>{message || "Yuklanmoqda..."}</p>;

  return (
    <div>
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
                  {user.blocked && ", bloklangan"}{" "}
                  <button
                    disabled={busy}
                    onClick={() =>
                      change(user, user.blocked ? "unblock" : "block")
                    }
                  >
                    {user.blocked ? "Blokdan chiqarish" : "Bloklash"}
                  </button>
                  <button
                    disabled={busy}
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
