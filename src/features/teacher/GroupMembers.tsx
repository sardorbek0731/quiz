import { History } from "../../shared/History";
import { useEffect, useState } from "react";
import { api } from "../../shared/api";

const labels = {
  approve: "Ariza tasdiqlandi",
  reject: "Ariza rad etildi",
  remove: "Guruhdan chiqarildi",
};
interface Decision {
  id: string;
  uid: string;
  name: string;
  at: string;
  actor: string;
  action: keyof typeof labels;
}
interface Member {
  revision: string;
  uid: string;
  name: string;
  login: string;
  profileUnavailable?: boolean;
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
  const [message, setMessage] = useState("");
  const url = `/api/teacher/members?groupId=${groupId}`;

  useEffect(() => {
    let active = true;
    api(url)
      .then(async (response) => {
        if (!response.ok) throw new Error();
        const data = await response.json();
        if (active) {
          setMembers(data);
          setError("");
        }
      })
      .catch(() => {
        if (active) {
          setMembers(null);
          setError("Ro‘yxatni yuklab bo‘lmadi");
        }
      });
    return () => {
      active = false;
    };
  }, [url, version]);

  async function change(
    member: Member,
    action: "approve" | "reject" | "remove" | "requestReset",
  ) {
    if (
      action === "requestReset" &&
      !confirm(
        `${groupLabel}\n${member.name} (${member.login}) uchun administratorga parolni tiklash so‘rovi yuborilsinmi?`,
      )
    ) {
      return;
    }
    if (
      (action === "reject" || action === "remove") &&
      !confirm(
        groupLabel +
          "\n" +
          member.name +
          " (" +
          (member.login || member.uid) +
          ") — " +
          (action === "reject"
            ? "ariza rad etilsinmi?"
            : "guruhdan chiqarilsinmi? Guruh testlariga kirish yopiladi va ishlatilmagan ruxsatlar bekor qilinadi. Avvalgi natijalar saqlanadi."),
      )
    )
      return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const response = await api(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          uid: member.uid,
          action,
          revision: member.revision,
          identity: member.profileUnavailable
            ? null
            : { name: member.name, login: member.login },
        }),
      });
      if (response.status === 409) {
        const data = await response.json();
        setMessage(
          data.code === "ACTIVE_ATTEMPT"
            ? data.error
            : "Profil yoki a’zolik o‘zgardi. Yangilangan ro‘yxatni tekshiring.",
        );
      } else if (!response.ok) throw new Error();
      else if (action === "requestReset") {
        setMessage(
          "So‘rov administratorga yuborildi. O‘quvchi administratorga shaxsan murojaat qilsin.",
        );
      }
    } catch {
      setMessage("Amal tasdiqlanmadi. Ro‘yxatni tekshiring.");
    }
    setMembers(null);
    setVersion((v) => v + 1);
    setBusy(false);
  }

  return (
    <div>
      <button disabled={busy} onClick={() => setVersion((v) => v + 1)}>
        Yangilash
      </button>
      <History<Decision>
        key={url + ":" + version}
        url={url + "&history=1"}
        title="A’zolik qarorlari tarixi"
        render={(e) => (
          <>
            {new Date(e.at).toLocaleString("uz-UZ")} · {e.name} ({e.uid}) ·{" "}
            {labels[e.action]} · O‘qituvchi ID — {e.actor}
          </>
        )}
      />
      {error && <p>{error}</p>}
      {message && <p role="alert">{message}</p>}
      {!members && !error && <p>Yuklanmoqda...</p>}
      {members?.length === 0 && <p>Hozircha o'quvchi yo'q</p>}
      <ul>
        {members?.map((member) => (
          <li key={member.uid}>
            {member.name} (
            {member.profileUnavailable
              ? "Profil tasdiqlanmadi · " + member.uid
              : member.login}
            ){" "}
            {member.status === "pending" ? (
              <>
                <button
                  disabled={busy || !!member.profileUnavailable}
                  onClick={() => change(member, "approve")}
                >
                  Tasdiqlash
                </button>
                <button
                  disabled={busy}
                  onClick={() => change(member, "reject")}
                >
                  Rad etish
                </button>
              </>
            ) : (
              <>
                ✅{" "}
                <button
                  disabled={busy || !!member.profileUnavailable}
                  onClick={() => change(member, "requestReset")}
                >
                  Tiklashni so‘rash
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
