import { useState } from "react";
import { api } from "./api";
import type { ScorePolicy } from "./scorePolicy";
import { scoreTimeline, type PublishedAttempt } from "./scoreTimeline";
import { useResultView, type Receipt, type ViewKind } from "./useResultView";

const modes = {
  instant: "Avtomatik · baholangach",
  afterClose: "Avtomatik · kirish yopilgach",
  afterAll: "Avtomatik · barcha urinishlar baholangach",
  manual: "O‘qituvchi tomonidan",
};
function date(at?: string) {
  return at && Number.isFinite(Date.parse(at))
    ? new Date(at).toLocaleString()
    : "aniq vaqt qayd etilmagan";
}
function usePages<T, Extra>(url: string, attemptId?: string) {
  type Page = Extra & {
    mode: keyof typeof modes;
    items: T[];
    nextCursor: string | null;
    revision?: string;
  };
  const [data, setData] = useState<Page | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function load() {
    setBusy(true);
    setError("");
    try {
      const more = data?.nextCursor
        ? "&" +
          new URLSearchParams({
            cursor: data.nextCursor,
            ...(data.revision && { revision: data.revision }),
          })
        : "";
      const response = await api(
        url + more,
        attemptId ? { headers: { "X-Attempt-Id": attemptId } } : {},
      );
      const page = await response.json();
      if (!response.ok) {
        if (response.status === 412) setData(null);
        setError(page.error || "Tarixni yangilang.");
      } else
        setData(
          data
            ? {
                ...data,
                items: [...data.items, ...page.items],
                nextCursor: page.nextCursor,
              }
            : page,
        );
    } catch {
      setError("Tarixni yuklab bo‘lmadi.");
    } finally {
      setBusy(false);
    }
  }
  function controls(label: string) {
    return (
      <>
        <button
          type="button"
          disabled={busy}
          aria-expanded={!!data}
          onClick={() => {
            if (data) {
              setData(null);
              setError("");
            } else void load();
          }}
        >
          {data ? label + "ni yopish" : label}
        </button>
        {busy && <span role="status"> Tarix yuklanmoqda…</span>}
        {error && (
          <p role="alert">
            {error}{" "}
            <button type="button" disabled={busy} onClick={load}>
              Qayta urinish
            </button>
          </p>
        )}
      </>
    );
  }
  const more = data?.nextCursor && (
    <button type="button" disabled={busy} onClick={load}>
      Oldingi yozuvlarni yuklash
    </button>
  );
  return { data, controls, more };
}

type Period = {
  number: number;
  count?: number;
  releasedAt?: string;
  recordedAt?: string;
};
export function ReleaseHistory({ testId }: { testId: string }) {
  const { data, controls, more } = usePages<Period, { currentClose?: string }>(
    "/api/teacher/history?releases=1&testId=" + testId,
  );
  return (
    <>
      {controls("E’lonlar tarixi")}
      {data && (
        <section aria-label="E’lonlar tarixi">
          <h4>{modes[data.mode]}</h4>
          {data.currentClose && (
            <p>Joriy jadvalda kirish yopilgan — {date(data.currentClose)}.</p>
          )}
          <p>
            Har bir urinishning baholangan va e’lon qilingan vaqtini
            o‘quvchining o‘zgarishlar tarixida ko‘rishingiz mumkin.
          </p>
          {!data.items.length &&
            data.mode !== "instant" &&
            data.mode !== "afterClose" && <p>Qayd etilgan e’lon davri yo‘q.</p>}
          <ul>
            {data.items.map((row) => (
              <li key={row.number}>
                {row.number}-davr
                {row.count !== undefined &&
                  " · " + row.count + " ta natija"} ·{" "}
                {data.mode === "afterClose"
                  ? "Kirish yopilgan"
                  : "E’lon qilingan"}{" "}
                — {date(row.releasedAt)}
                {row.recordedAt &&
                  row.recordedAt !== row.releasedAt &&
                  " · Qayd etilgan — " + date(row.recordedAt)}
              </li>
            ))}
          </ul>
          {more}
        </section>
      )}
    </>
  );
}

const label = (number: number | null) =>
  number ? number + "-urinish" : "Urinish raqami noma’lum";
function score(value: { score: number; total: number; number: number | null }) {
  return value.score + "/" + value.total + " (" + label(value.number) + ")";
}
interface Props {
  testId: string;
  attemptId: string;
  url: string;
  revision: string;
  policy: ScorePolicy;
  final: { attemptId: string; score: number; total: number } | null;
  receipt?: Receipt;
  onViewed?: (kind: ViewKind) => void;
}
export function ResultHistory({
  url,
  revision,
  policy,
  final,
  attemptId,
  testId,
  receipt,
  onViewed,
}: Props) {
  const { data, controls, more } = usePages<
    PublishedAttempt,
    {
      seen?: {
        attemptId: string;
        version: number;
        at: string;
        current: boolean;
      };
    }
  >(url + "&events=1&revision=" + encodeURIComponent(revision), attemptId);
  const complete = !!data && data.nextCursor === null;
  const viewed = data?.items.find(
    (item) => item.attemptId === data.seen?.attemptId,
  );
  const { events, known } = scoreTimeline(
    data?.items ?? [],
    policy,
    complete ? final : null,
  );
  useResultView(
    testId,
    attemptId,
    "history",
    complete && events.length && final ? receipt : undefined,
    onViewed,
  );
  return (
    <>
      {controls("O‘zgarishlar tarixi")}
      {data && (
        <section aria-label="O‘zgarishlar tarixi">
          <h4>E’lon qilingan baholar · {modes[data.mode]}</h4>
          {!complete ? (
            <p>
              Yakuniy bahoning o‘zgarishini ko‘rish uchun oldingi yozuvlarni ham
              yuklang.
            </p>
          ) : !events.length ? (
            <p>E’lon qilingan baho yo‘q.</p>
          ) : (
            !known && (
              <p>
                Yakuniy baho tarixini aniq tiklash uchun ma’lumot yetarli emas.
              </p>
            )
          )}
          <ol>
            {events.map(({ release, changes, version, at, before, after }) => (
              <li key={release?.attemptId ?? "v" + version}>
                {release ? (
                  <>
                    <strong>
                      {label(release.number)} · Natija e’lon qilindi —{" "}
                      {release.score}/{release.total}
                    </strong>
                    {release.round && " · " + release.round + "-davr"}
                    <p>
                      Baholangan — {date(release.gradedAt)}. E’lon qilingan —{" "}
                      {date(at)}.
                    </p>
                  </>
                ) : (
                  <>
                    <strong>
                      Kalit tuzatildi · {version}-versiya · {date(at)}
                    </strong>
                    {changes.map((c) => (
                      <p key={c.attemptId}>
                        {label(c.number)} — {c.before}/{c.total} → {c.score}/
                        {c.total}
                      </p>
                    ))}
                  </>
                )}
                {known && after && (
                  <p>
                    {before &&
                    before.attemptId === after.attemptId &&
                    before.score === after.score
                      ? "Yakuniy baho o‘zgarmadi — " + score(after)
                      : "Yakuniy baho — " +
                        (before ? score(before) + " → " : "") +
                        score(after)}
                    {before &&
                      before.attemptId !== after.attemptId &&
                      " · Asos bo‘lgan urinish almashdi."}
                  </p>
                )}
              </li>
            ))}
          </ol>
          {more}
          {url.startsWith("/api/teacher/") && (
            <p>
              {data.seen
                ? (data.seen.current
                    ? "O‘quvchi ushbu natijani ko‘rgan — "
                    : "Avvalgi natija ko‘rilgan — ") +
                  date(data.seen.at) +
                  (viewed ? " · " + label(viewed.number) : "") +
                  " · " +
                  data.seen.version +
                  "-versiya" +
                  (data.seen.current
                    ? ""
                    : ". Joriy natija ko‘rilgani qayd etilmagan.")
                : "Natija ko‘rilgani qayd etilmagan."}
            </p>
          )}
        </section>
      )}
    </>
  );
}
