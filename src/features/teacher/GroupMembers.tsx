import { useEffect, useState } from "react";
import { api } from "../../shared/api";

interface Member {
  uid: string;
  name: string;
  login: string;
  status: "pending" | "approved";
}

export function GroupMembers({
  groupId,
  groupLabel,
}: {
  groupId: string;
  groupLabel: string;
}) {
  const [members, setMembers] = useState<Member[] | null>(null);
  const [version, setVersion] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const url = `/api/teacher/members?groupId=${groupId}`;

  useEffect(() => {
    api(url)
      .then(async (response) => {
        if (!response.ok) throw new Error();
        setMembers(await response.json());
      })
      .catch(() => setError("Ro'yxatni yuklab bo'lmadi"));
  }, [url, version]);

  async function change(
    member: Member,
    action: "approve" | "remove" | "password",
  ) {
    if (
      action === "password" &&
      !confirm(
        `${groupLabel}\n${member.name} (${member.login}) uchun yangi parol yaratilsinmi?`,
      )
    ) {
      return;
    }
    setBusy(true);
    setError("");
    setNewPassword("");
    try {
      const response = await api(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ uid: member.uid, action }),
      });
      if (!response.ok) throw new Error();
      if (action === "password") {
        const data = (await response.json()) as { password: string };
        setNewPassword(`${member.login} uchun yangi parol: ${data.password}`);
      }
    } catch {
      setError("Amal bajarilmadi");
    }
    setVersion((v) => v + 1);
    setBusy(false);
  }

  return (
    <div>
      <button onClick={() => setVersion((v) => v + 1)}>Yangilash</button>
      {error && <p>{error}</p>}
      {newPassword && <p>{newPassword}</p>}
      {!members && !error && <p>Yuklanmoqda...</p>}
      {members?.length === 0 && <p>Hozircha o'quvchi yo'q</p>}
      <ul>
        {members?.map((member) => (
          <li key={member.uid}>
            {member.name} ({member.login}){" "}
            {member.status === "pending" ? (
              <>
                <button
                  disabled={busy}
                  onClick={() => change(member, "approve")}
                >
                  Tasdiqlash
                </button>
                <button
                  disabled={busy}
                  onClick={() => change(member, "remove")}
                >
                  Rad etish
                </button>
              </>
            ) : (
              <>
                ✅{" "}
                <button
                  disabled={busy}
                  onClick={() => change(member, "password")}
                >
                  Parolni tiklash
                </button>
                <button
                  disabled={busy}
                  onClick={() => change(member, "remove")}
                >
                  Guruhdan chiqarish
                </button>
              </>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
