import { useEffect, useRef, useState } from "react";
import { api } from "../../shared/api";
import { kindLabels, type TestKind } from "../../shared/testKind";
import { analysisLabels, type AnalysisMode } from "../../shared/analysisMode";

interface Source {
  testId: string;
  title: string;
  group?: string;
  kind: TestKind;
  status: "draft" | "published" | "cancelled";
  mode: AnalysisMode;
  openedAt?: string;
}
const relationLabels = {
  same: "Shu versiya",
  identical: "Bir xil matn va variantlar",
  different: "Boshqa versiya",
  unknown: "Versiya noma’lum",
};
interface Usage extends Source {
  relation: keyof typeof relationLabels;
}

export interface UsageQuestion {
  id: string;
  revision: string;
  usage: { count: number; exposed: number; full: boolean };
}
export interface Bank<T> {
  questions: T[];
  snapshot: string;
  needsIndex: boolean;
  incomplete: boolean;
}
export function HistoryWarning() {
  return (
    <p role="alert">
      Ayrim testlarning tarixi tekshirilmadi. Foydalanish soni va
      ogohlantirishlar to‘liq bo‘lmasligi mumkin.
    </p>
  );
}

type Page = { items: Usage[]; next: string | null; incomplete: boolean };
export function QuestionUsage({
  question,
  snapshot,
}: {
  question: UsageQuestion;
  snapshot: string;
}) {
  const { id, revision, usage } = question;
  const [page, setPage] = useState<Page | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (!usage.count) return null;
  async function load() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const params = new URLSearchParams({
        history: id,
        ...(page?.next && { after: page.next }),
      });
      const response = await api("/api/teacher/questions?" + params, {
        headers: {
          "X-Question-Revision": revision,
          "X-Usage-Snapshot": encodeURIComponent(snapshot),
        },
        cache: "no-store",
      });
      if (!response.ok) {
        setError((await response.json()).error || "Tarix yuklanmadi.");
        return;
      }
      const next: Page = await response.json();
      setPage({ ...next, items: [...(page?.items ?? []), ...next.items] });
    } catch {
      setError("Tarixni yuklab bo‘lmadi. Qayta urinib ko‘ring.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      {usage.exposed > 0 && (
        <p role="status">
          <strong>Diqqat!</strong> Bu savol {usage.exposed} ta testning ochilgan
          tahlilida bor.
          {usage.full
            ? " To‘g‘ri javob avval ko‘rsatilgan bo‘lishi mumkin."
            : " Xatolar tahlili avval ochilgan."}
        </p>
      )}
      <details
        onToggle={(e) => {
          if (e.currentTarget.open && !page && !error) void load();
        }}
      >
        <summary>Savol ishlatilgan testlar ({usage.count})</summary>
        <ul>
          {page?.items.map((u) => (
            <li key={u.testId}>
              {u.group && u.group + " · "}“{u.title}” · {kindLabels[u.kind]} ·{" "}
              {relationLabels[u.relation]}
              {u.status === "draft"
                ? " · Qoralama"
                : u.status === "cancelled"
                  ? " · Bekor qilingan"
                  : " · E’lon qilingan"}
              {u.openedAt &&
                " · " +
                  analysisLabels[u.mode] +
                  " ochilgan — " +
                  new Date(u.openedAt).toLocaleString()}
            </li>
          ))}
        </ul>
        {page?.incomplete && <HistoryWarning />}
        {error && <p role="alert">{error}</p>}
        {busy ? (
          <p role="status">Yuklanmoqda...</p>
        ) : (
          (error || page?.next) && (
            <button type="button" onClick={load}>
              {error ? "Qayta urinish" : "Yana 10 ta"}
            </button>
          )
        )}
      </details>
    </>
  );
}

const conflictLabels = {
  future: "Hali boshlanmagan",
  open: "Kirish ochiq",
  attempts: "Yakunlanmagan urinish bor",
  permissions: "Amaldagi ruxsat bor",
};
export interface Conflict {
  testId: string;
  title: string;
  group?: string;
  state: keyof typeof conflictLabels;
  questions: { number: number; text: string }[];
}

export function AnalysisConflicts({
  conflicts = [],
}: {
  conflicts: Conflict[];
}) {
  if (!conflicts.length) return null;
  const count = new Set(
    conflicts.flatMap((c) => c.questions.map((q) => q.number)),
  ).size;
  return (
    <section>
      <strong>
        {count} ta savol {conflicts.length} ta nazorat testida takrorlangan
      </strong>
      {conflicts.map((c) => (
        <details key={c.testId}>
          <summary>
            {c.group && c.group + " · "}“{c.title}” — {c.questions.length} ta
            savol. {conflictLabels[c.state]}.
          </summary>
          <ol>
            {c.questions.map((q) => (
              <li key={q.number} value={q.number}>
                {q.text}
              </li>
            ))}
          </ol>
        </details>
      ))}
    </section>
  );
}

export interface Exposure {
  revision: string;
  sources: (Source & { numbers: number[] })[];
}
export function ReuseDialog({
  title,
  exposure,
  onCancel,
  onPublish,
}: {
  title: string;
  exposure: Exposure;
  onCancel: () => void;
  onPublish: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label="Takrorlangan savollarni tekshirish"
      onCancel={onCancel}
    >
      <h3>“{title}” testidagi ayrim savollar avval ochilgan</h3>
      <p>
        O‘quvchilar ushbu savollarni yoki ularning to‘g‘ri javoblarini oldin
        ko‘rgan bo‘lishi mumkin. Nazorat uchun ularni almashtirish tavsiya
        etiladi.
      </p>
      <ul>
        {exposure.sources.map((s) => (
          <li key={s.testId}>
            {s.group && s.group + " · "}“{s.title}” · {analysisLabels[s.mode]}.
            Yangi testdagi savol raqamlari — {s.numbers.join(", ")}.
          </li>
        ))}
      </ul>
      <button type="button" onClick={onCancel}>
        Qoralamaga qaytish
      </button>
      <button type="button" onClick={onPublish}>
        Ogohlantirishni tushundim, e’lon qilish
      </button>
    </dialog>
  );
}
