import { useState } from "react";
import { api } from "../../shared/api";

const labels = {
  block: "Bloklash",
  unblock: "Blokdan chiqarish",
  syncBlocked: "Profilni yangilash (bloklangan)",
  syncEnabled: "Profilni yangilash (faol)",
  requestReset: "Parolni tiklash so‘rovi",
  issueReset: "Tiklash kodini tayyorlash",
};
interface Entry {
  id: string;
  at: string;
  actor: string;
  action: keyof typeof labels;
  confirmed: boolean;
}

export function AccountHistory({ uid }: { uid: string }) {
  const [page, setPage] = useState<{ events: Entry[]; next?: string }>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  async function load() {
    setLoading(true);
    setError(false);
    try {
      const params = new URLSearchParams({ history: uid });
      if (page?.next) params.set("cursor", page.next);
      const response = await api("/api/admin/users?" + params);
      if (!response.ok) throw Error();
      const data = await response.json();
      const events = new Map(
        (page?.events ?? []).map((event) => [event.id, event]),
      );
      for (const event of data.events) events.set(event.id, event);
      setPage({ events: [...events.values()], next: data.next });
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }
  return (
    <>
      <button
        disabled={loading}
        aria-expanded={!!page}
        onClick={() => {
          if (page) {
            setPage(undefined);
            setError(false);
          } else void load();
        }}
      >
        {page ? "Tarixni yopish" : "Amallar tarixi"}
      </button>
      {error && <p role="alert">Tarix yuklanmadi. Qayta urining.</p>}
      {page && (
        <>
          <p>
            Akkaunt ID — {uid}. Kod tayyorlanishi parol o‘zgarganini
            bildirmaydi.
          </p>
          <ol>
            {page.events.map((e) => (
              <li key={e.id}>
                {new Date(e.at).toLocaleString("uz-UZ")} · {labels[e.action]} ·{" "}
                {e.action === "requestReset" ? "O‘qituvchi" : "Administrator"}{" "}
                ID — {e.actor} ·{" "}
                {e.confirmed ? "Tasdiqlandi" : "Natija tasdiqlanmadi"}
              </li>
            ))}
          </ol>
          {!page.events.length && !page.next && <p>Hozircha yozuv yo‘q.</p>}
          {page.next && (
            <button disabled={loading} onClick={load}>
              Oldingi amallar
            </button>
          )}
        </>
      )}
      {loading && <span role="status">Tarix yuklanmoqda…</span>}
    </>
  );
}
