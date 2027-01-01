import { AccountHistory } from "./AccountHistory";
import { useEffect, useState } from "react";
import { api } from "../../shared/api";

interface User {
  uid: string;
  name: string;
  login: string;
  role: "teacher" | "student";
  blocked: boolean;
  validSince: string;
  revision: string;
  resetRequested: boolean;
  needsSync: boolean;
  identityMismatch: boolean;
  unavailable: boolean;
}

export function UserList() {
  const [users, setUsers] = useState<User[] | null>(null);
  const [version, setVersion] = useState(0);
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [message, setMessage] = useState("");
  const [issued, setIssued] = useState<{ login: string; code: string } | null>(
    null,
  );
  useEffect(() => {
    if (!issued) return;
    const hide = () => setIssued(null);
    const timer = setTimeout(hide, 60000);
    window.addEventListener("pagehide", hide);
    document.addEventListener("visibilitychange", hide);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("pagehide", hide);
      document.removeEventListener("visibilitychange", hide);
    };
  }, [issued]);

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
    action: "block" | "unblock" | "issueReset" | "sync",
  ) {
    const label = {
      sync: "profildagi holatni yangilash",
      block: "bloklash",
      unblock: "blokdan chiqarish",
      issueReset: "bir martalik tiklash kodini olish",
    }[action];
    if (
      !confirm(
        action === "issueReset"
          ? `${user.name} (${user.login}) shaxsini mustaqil tekshirdingizmi? Kodni faqat akkaunt egasiga bering.`
          : `${user.name} (${user.login}) uchun ${label} amalini tasdiqlaysizmi?${action === "block" && user.role === "student" ? "\nFaol test vaqti to‘xtamaydi. Saqlangan javoblar qoladi." : ""}`,
      )
    )
      return;
    setIssued(null);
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
          ...(action === "issueReset" && {
            login: user.login,
            revision: user.revision,
          }),
        }),
      });
      const data = await response.json();
      if (!response.ok) setMessage(data.error ?? "Amal tasdiqlanmadi.");
      else if (data.warning) setMessage(data.warning);
      else if (action === "issueReset") {
        if (document.visibilityState === "visible")
          setIssued({ login: user.login, code: data.code });
        else
          setMessage(
            "Sahifa berkitilgani sababli kod yashirildi. Bir daqiqadan so‘ng yangi kod oling.",
          );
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
      <button
        disabled={busy}
        onClick={() => {
          setIssued(null);
          setBusy(true);
          setVersion((v) => v + 1);
        }}
      >
        Ro‘yxatni yangilash
      </button>
      {issued && (
        <div role="status">
          <p>
            {issued.login} uchun bir martalik kod. Faqat akkaunt egasiga shaxsan
            bering. Kod ekrandan 60 soniyada yashiriladi.
          </p>
          <code>{issued.code}</code>{" "}
          <button onClick={() => setIssued(null)}>Yashirish</button>
        </div>
      )}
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
                  {user.resetRequested && <strong>Tiklash so‘ralgan · </strong>}
                  {user.name} {user.login && `(${user.login})`}
                  {user.identityMismatch && (
                    <strong> · Login akkauntga mos emas ({user.uid})</strong>
                  )}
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
                    disabled={
                      busy ||
                      user.unavailable ||
                      user.identityMismatch ||
                      user.blocked ||
                      !!loadError
                    }
                    onClick={() => change(user, "issueReset")}
                  >
                    Tiklash kodini olish
                  </button>
                  <AccountHistory key={version} uid={user.uid} />
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </div>
  );
}
