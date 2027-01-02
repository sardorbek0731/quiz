import { History } from "../../shared/History";
import { useState } from "react";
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

interface Page {
  members: Member[];
  next?: string;
}

export function GroupMembers({
  groupId,
  groupLabel,
  readOnly,
}: {
  groupId: string;
  groupLabel: string;
  readOnly?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [pages, setPages] = useState<Page[]>([]);
  const [index, setIndex] = useState(0);
  const page = pages[index];
  const members = page?.members;
  const [version, setVersion] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const url = `/api/teacher/members?groupId=${groupId}`;

  async function load(next?: string) {
    setBusy(true);
    setError("");
    if (!next) {
      setPages([]);
      setIndex(0);
      setVersion((v) => v + 1);
    }
    try {
      const response = await api(url + "&page=1", {
        headers: next
          ? { "X-Members-Page": encodeURIComponent(next) }
          : undefined,
        cache: "no-store",
        signal: AbortSignal.timeout(15000),
      });
      if (response.status === 409) {
        setPages([]);
        setIndex(0);
        setError("Ro‘yxat eskirdi. Yangilab, qayta urinib ko‘ring.");
        return;
      }
      if (!response.ok) throw Error();
      const data: Page = await response.json();
      if (
        !Array.isArray(data?.members) ||
        (data.next !== undefined && typeof data.next !== "string")
      )
        throw Error();
      setPages(next ? [...pages, data] : [data]);
      setIndex(next ? pages.length : 0);
    } catch {
      setError("Ro‘yxatni yuklab bo‘lmadi. Qayta urinib ko‘ring.");
    } finally {
      setBusy(false);
    }
  }

  function refresh() {
    setOpen(true);
    setMessage("");
    void load();
  }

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
        signal: AbortSignal.timeout(15000),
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
    // The decision may change ordering, even if only its reply was lost.
    await load();
  }

  if (!open)
    return (
      <button onClick={refresh} aria-expanded={false}>
        A’zolar va arizalar
      </button>
    );

  return (
    <div>
      <button
        aria-expanded={true}
        disabled={busy}
        onClick={() => {
          setOpen(false);
          setPages([]);
          setIndex(0);
        }}
      >
        Ro‘yxatni yopish
      </button>
      <button disabled={busy} onClick={refresh}>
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
      {error && <p role="alert">{error}</p>}
      {message && <p role="alert">{message}</p>}
      {busy && <p role="status">Kutilmoqda...</p>}
      {members?.length === 0 && !page?.next && index === 0 && (
        <p>Hozircha o‘quvchi yo‘q</p>
      )}
      {page && (index > 0 || page.next) && (
        <div>
          <button
            disabled={busy || index === 0}
            onClick={() => setIndex(index - 1)}
          >
            Oldingi
          </button>{" "}
          {index + 1}-sahifa{" "}
          <button
            disabled={busy || !page.next}
            onClick={() => {
              if (pages[index + 1]) setIndex(index + 1);
              else if (page.next) void load(page.next);
            }}
          >
            Keyingi
          </button>
        </div>
      )}
      <ul>
        {members?.map((member) => (
          <li key={member.uid}>
            {member.name} (
            {member.profileUnavailable
              ? "Profil tasdiqlanmadi · " + member.uid
              : member.login}
            ){" "}
            {readOnly ? (
              member.status === "pending" ? (
                "Kutilmoqda"
              ) : (
                "Tasdiqlangan"
              )
            ) : member.status === "pending" ? (
              <>
                Kutilmoqda{" "}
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
