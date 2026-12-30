import { useState } from "react";
import { api } from "../../shared/api";

const labels = {
  publish: "Test e’lon qilindi",
  extend: "Muddat uzaytirildi",
  shorten: "Muddat qisqartirildi",
  reopen: "Test qayta ochildi",
  close: "Yangi kirish yopildi",
  finish: "Oddiy urinishlar yakunlandi",
  cancel: "Test bekor qilindi",
  archive: "Test arxivlandi",
  restore: "Test arxivdan qaytarildi",
  late: "Muddat o‘zgarishi kechikdi va kuchga kirmadi",
  change: "Muddat o‘zgartirildi",
  legacyClose: "Yopish amali bajarildi",
};

type Entry = {
  action: keyof typeof labels;
  at: string;
  reason?: string;
  opensAt?: string;
  previousClose?: string;
  closesAt?: string;
  stopped?: number;
  continuing?: number;
  affected?: number;
};
type Page = { items: Entry[]; next: number | null; legacy: boolean };

const date = (value: string) => new Date(value).toLocaleString();
function EventDetails({ item }: { item: Entry }) {
  return (
    <li>
      <time dateTime={item.at}>{date(item.at)}</time>
      {" · "}
      <strong>{labels[item.action]}</strong>
      {item.opensAt && item.closesAt && (
        <div>
          {date(item.opensAt)} – {date(item.closesAt)}
        </div>
      )}
      {item.previousClose &&
        (item.closesAt ? (
          <div>
            {date(item.previousClose)} → {date(item.closesAt)}
          </div>
        ) : (
          <div>Avvalgi muddat saqlandi — {date(item.previousClose)}</div>
        ))}
      {item.stopped != null && item.continuing != null && (
        <div>
          Yakunlandi — {item.stopped} ta. Davom etdi — {item.continuing} ta.
        </div>
      )}
      {!!item.affected && (
        <div>Muddati o‘zgargan urinishlar — {item.affected} ta.</div>
      )}
      {item.reason && <div>Sabab — {item.reason}</div>}
    </li>
  );
}

export function ScheduleHistory({
  testId,
  revision,
  reload,
}: {
  testId: string;
  revision: string;
  reload: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState<Page | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<"stale" | "retry" | null>(null);

  async function load(previous: Page | null) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const params = new URLSearchParams({ id: testId, revision });
      if (previous?.next) params.set("before", String(previous.next));
      const res = await api("/api/teacher/schedule-history?" + params);
      if (res.status === 409) return setError("stale");
      if (!res.ok) return setError("retry");
      const result: Page = await res.json();
      setPage({
        ...result,
        items: [...(previous?.items ?? []), ...result.items],
      });
    } catch {
      setError("retry");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => {
          setOpen(!open);
          if (!open && !busy) {
            setPage(null);
            void load(null);
          }
        }}
      >
        {open ? "Jadval tarixini yashirish" : "Jadval tarixi"}
      </button>
      {open && (
        <section aria-label="Jadval tarixi">
          {page && (
            <>
              <h4>Jadval tarixi</h4>
              <p>Siz bajargan amallar eng yangisidan boshlab ko‘rsatilgan.</p>
              <ol>
                {page.items.map((item, i) => (
                  <EventDetails key={i} item={item} />
                ))}
              </ol>
              {page.legacy && (
                <p>
                  Bu testning dastlabki jadvali saqlanmagan. Eski yozuvlarda
                  ayrim tafsilotlar yetishmasligi mumkin.
                </p>
              )}
            </>
          )}
          {busy && <p role="status">Jadval tarixi yuklanmoqda…</p>}
          {error === "stale" ? (
            <p role="alert">
              Test o‘zgardi.{" "}
              <button onClick={reload}>Ro‘yxatni yangilash</button>
            </p>
          ) : error ? (
            <p role="alert">
              Jadval tarixini to‘liq yuklab bo‘lmadi.{" "}
              <button onClick={() => load(page)}>Qayta urinish</button>
            </p>
          ) : (
            page?.next &&
            !busy && (
              <button onClick={() => load(page)}>Oldingi o‘zgarishlar</button>
            )
          )}
        </section>
      )}
    </>
  );
}
