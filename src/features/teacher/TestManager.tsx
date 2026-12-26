import { useEffect, useState, type SubmitEvent } from "react";
import { api } from "../../shared/api";
import { TestControls } from "./TestControls";
import { TestResults } from "./TestResults";

interface Group {
  id: string;
  name: string;
}
interface Question {
  id: string;
  topic: string;
  text: string;
}
interface Test {
  id: string;
  title: string;
  duration: number | null;
  opensAt: string;
  status: string;
  revision: string;
}
interface Draft {
  revision: string;
  title: string;
  groupId: string;
  duration: number | null;
  opensAt: string;
  closesAt: string;
  shuffle: boolean;
  results: string;
  questionIds: string[];
}

async function load<T>(path: string): Promise<T> {
  const response = await api(path);
  if (!response.ok) throw new Error();
  return response.json();
}

// ISO vaqtni datetime-local maydoni formatiga o'tkazadi
function toLocal(iso?: string) {
  if (!iso) return "";
  const date = new Date(iso);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16);
}

const statusLabels: Record<string, string> = {
  draft: "qoralama",
  published: "e'lon qilingan",
  cancelled: "bekor qilingan",
};

export function TestManager() {
  const [tests, setTests] = useState<Test[] | null>(null);
  const [form, setForm] = useState<string | null>(null); // "new" yoki test ID
  const [shownId, setShownId] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const reload = () => setVersion((v) => v + 1);

  useEffect(() => {
    load<Test[]>("/api/teacher/tests")
      .then(setTests)
      .catch(() => setError("Testlarni yuklab bo'lmadi"));
  }, [version]);

  async function act(test: Test, method: "POST" | "DELETE") {
    if (
      !confirm(
        method === "POST" ? "Test e'lon qilinsinmi?" : "Test o'chirilsinmi?",
      )
    )
      return;
    setBusy(true);
    setError("");
    try {
      const response = await api(`/api/teacher/test?id=${test.id}`, {
        method,
        headers: { "X-Draft-Revision": test.revision },
      });
      if (!response.ok)
        setError(((await response.json()) as { error: string }).error);
    } catch {
      setError("Server bilan bog'lanib bo'lmadi");
    }
    reload();
    setBusy(false);
  }

  return (
    <div>
      <h2>Testlarim</h2>
      {!form && (
        <button disabled={busy} onClick={() => { setError(""); setForm("new"); }}>
          Yangi test
        </button>
      )}
      {form && (
        <TestForm
          key={form}
          testId={form === "new" ? null : form}
          onClose={() => setForm(null)}
          onSaved={() => {
            setForm(null);
            reload();
          }}
        />
      )}
      {error && <p>{error}</p>}
      <ul>
        {tests?.map((test) => (
          <li key={test.id}>
            {test.title}
            {test.duration !== null && `, ${test.duration} daqiqa`}
            {test.opensAt && `, ${new Date(test.opensAt).toLocaleString()}`}
            {" "}({statusLabels[test.status]}){" "}
            {test.status === "draft" ? (
              <>
                <button disabled={busy || !!form} onClick={() => { setError(""); setForm(test.id); }}>
                  Tahrirlash
                </button>
                <button disabled={busy || !!form} onClick={() => act(test, "POST")}>
                  E'lon qilish
                </button>
                <button disabled={busy || !!form} onClick={() => act(test, "DELETE")}>
                  O'chirish
                </button>
              </>
            ) : (
              <button
                onClick={() => setShownId(shownId === test.id ? null : test.id)}
              >
                Natijalar
              </button>
            )}
            {shownId === test.id && <TestResults testId={test.id} />}
            {test.status === "published" && (
              <TestControls testId={test.id} onDone={reload} />
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

function TestForm({
  testId,
  onClose,
  onSaved,
}: {
  testId: string | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [data, setData] = useState<{
    groups: Group[];
    questions: Question[];
    draft: Draft | null;
  } | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    if (!dirty) return;
    function warn(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = true;
    }
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  useEffect(() => {
    Promise.all([
      load<Group[]>("/api/teacher/groups"),
      load<Question[]>("/api/teacher/questions"),
      testId
        ? load<Draft>(`/api/teacher/test?id=${testId}`)
        : Promise.resolve(null),
    ])
      .then(([groups, questions, draft]) => {
        setData({ groups, questions, draft });
        // Bankdan o'chirilgan savollar tanlovdan chiqariladi
        setSelected(
          draft?.questionIds.filter((id) =>
            questions.some((q) => q.id === id),
          ) ?? [],
        );
      })
      .catch(() => setMessage("Ma'lumotlarni yuklab bo'lmadi"));
  }, [testId]);

  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const iso = (name: string) => {
      const value = form.get(name);
      return value ? new Date(String(value)).toISOString() : "";
    };
    setBusy(true);
    setMessage("");
    try {
      const response = await api(
        testId ? `/api/teacher/test?id=${testId}` : "/api/teacher/tests",
        {
          method: testId ? "PUT" : "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            revision: data?.draft?.revision,
            title: form.get("title"),
            groupId: form.get("groupId"),
            duration: form.get("duration") ? Number(form.get("duration")) : null,
            opensAt: iso("opensAt"),
            closesAt: iso("closesAt"),
            shuffle: form.get("shuffle") === "on",
            results: form.get("results"),
            questionIds: selected,
          }),
        },
      );
      if (response.ok) return onSaved();
      setMessage(((await response.json()) as { error: string }).error);
    } catch {
      setMessage("Server bilan bog'lanib bo'lmadi");
    }
    setBusy(false);
  }

  if (!data) return (
    <div>
      <p>{message || "Yuklanmoqda..."}</p>
      <button onClick={onClose}>Yopish</button>
    </div>
  );
  const { groups, questions, draft } = data;

  return (
    <form onSubmit={submit} onChange={() => setDirty(true)}>
      <fieldset disabled={busy}>
      <legend>Qoralama uchun faqat test nomi majburiy</legend>
      <input
        name="title"
        aria-label="Test nomi"
        placeholder="Test nomi"
        maxLength={100}
        defaultValue={draft?.title}
        required
      />
      <select name="groupId" aria-label="Guruh" defaultValue={draft?.groupId ?? ""}>
        <option value="">Guruhni tanlang</option>
        {groups.map((g) => (
          <option key={g.id} value={g.id}>
            {g.name}
          </option>
        ))}
      </select>
      <label>
        {" "}
        Davomiyligi (daqiqa){" "}
        <input
          name="duration"
          type="number"
          min={1}
          max={300}
          defaultValue={draft?.duration ?? ""}
        />
      </label>
      <br />
      <label>
        Ochilish{" "}
        <input
          name="opensAt"
          type="datetime-local"
          defaultValue={toLocal(draft?.opensAt)}
        />
      </label>
      <label>
        {" "}
        Yopilish{" "}
        <input
          name="closesAt"
          type="datetime-local"
          defaultValue={toLocal(draft?.closesAt)}
        />
      </label>
      <br />
      <label>
        <input
          name="shuffle"
          type="checkbox"
          defaultChecked={draft?.shuffle ?? true}
        />{" "}
        Savol va variantlarni aralashtirish
      </label>
      <br />
      <label>
        Natija ko'rinishi{" "}
        <select name="results" defaultValue={draft?.results ?? "afterClose"}>
          <option value="afterClose">Test yopilgandan keyin</option>
          <option value="instant">Darhol</option>
          <option value="manual">Men e'lon qilganda</option>
        </select>
      </label>

      <p>Savollar ({selected.length} ta tanlandi)</p>
      {questions.map((q) => (
        <div key={q.id}>
          <label>
            <input
              type="checkbox"
              checked={selected.includes(q.id)}
              onChange={(e) =>
                setSelected(
                  e.target.checked
                    ? [...selected, q.id]
                    : selected.filter((id) => id !== q.id),
                )
              }
            />{" "}
            {q.topic}: {q.text}
          </label>
        </div>
      ))}

      <button disabled={busy}>
        {busy ? "Saqlanmoqda..." : "Qoralama saqlash"}
      </button>
      <button type="button" onClick={() => {
        if (!dirty || confirm("Saqlanmagan o'zgarishlar yo'qoladi. Yopilsinmi?")) onClose();
      }}>
        Yopish
      </button>
      {message && <p role="alert">{message}</p>}
      </fieldset>
    </form>
  );
}
