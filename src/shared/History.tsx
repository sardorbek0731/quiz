import { useState } from "react";
import { api } from "./api";

import type { ReactNode } from "react";
export function History<Entry extends { id: string }>({
  url,
  title,
  children,
  render,
}: {
  url: string;
  title: string;
  children?: ReactNode;
  render: (entry: Entry) => ReactNode;
}) {
  const [page, setPage] = useState<{ events: Entry[]; next?: string }>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  async function load() {
    setLoading(true);
    setError(false);
    try {
      const response = await api(
        url + (page?.next ? "&cursor=" + encodeURIComponent(page.next) : ""),
      );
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
        {page ? "Tarixni yopish" : title}
      </button>
      {error && <p role="alert">Tarix yuklanmadi. Qayta urining.</p>}
      {page && (
        <>
          {children}
          <ol>
            {page.events.map((e) => (
              <li key={e.id}>{render(e)}</li>
            ))}
          </ol>{" "}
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
