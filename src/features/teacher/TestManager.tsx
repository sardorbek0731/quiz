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
  duration: number;
  opensAt: string;
  status: string;
}
interface Draft {
  title: string;
  groupId: string;
  duration: number;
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

  async function act(id: string, method: "POST" | "DELETE") {
    if (
      !confirm(
        method === "POST" ? "Test e'lon qilinsinmi?" : "Test o'chirilsinmi?",
      )
    )
      return;
    setBusy(true);
    setError("");
    try {
      const response = await api(`/api/teacher/test?id=${id}`, { method });
      if (!response.ok)
        setError(((await response.json()) as { error: string }).error);
      else if (form === id) setForm(null);
    } catch {
      setError("Server bilan bog'lanib bo'lmadi");
    }
    reload();
    setBusy(false);
  }

  return (
    <div>
      <h2>Testlarim</h2>
      <button onClick={() => setForm(form ? null : "new")}>
        {form ? "Yopish" : "Yangi test"}
      </button>
      {form && (
        <TestForm
          key={form}
          testId={form === "new" ? null : form}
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
            {test.title}, {test.duration} daqiqa,{" "}
            {new Date(test.opensAt).toLocaleString()} (
            {statusLabels[test.status]}){" "}
            {test.status === "draft" ? (
              <>
                <button disabled={busy} onClick={() => setForm(test.id)}>
                  Tahrirlash
                </button>
                <button disabled={busy} onClick={() => act(test.id, "POST")}>
                  E'lon qilish
                </button>
                <button disabled={busy} onClick={() => act(test.id, "DELETE")}>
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
  onSaved,
}: {
  testId: string | null;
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
    setBusy(true);
    setMessage("");
    try {
      const response = await api(
        testId ? `/api/teacher/test?id=${testId}` : "/api/teacher/tests",
        {
          method: testId ? "PUT" : "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            title: form.get("title"),
            groupId: form.get("groupId"),
            duration: Number(form.get("duration")),
            opensAt: new Date(String(form.get("opensAt"))).toISOString(),
            closesAt: new Date(String(form.get("closesAt"))).toISOString(),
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

  if (!data) return <p>{message || "Yuklanmoqda..."}</p>;
  const { groups, questions, draft } = data;

  return (
    <form onSubmit={submit}>
      <input
        name="title"
        placeholder="Test nomi"
        maxLength={100}
        defaultValue={draft?.title}
        required
      />
      <select name="groupId" defaultValue={draft?.groupId ?? ""} required>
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
          defaultValue={draft?.duration ?? 30}
          required
        />
      </label>
      <br />
      <label>
        Ochilish{" "}
        <input
          name="opensAt"
          type="datetime-local"
          defaultValue={toLocal(draft?.opensAt)}
          required
        />
      </label>
      <label>
        {" "}
        Yopilish{" "}
        <input
          name="closesAt"
          type="datetime-local"
          defaultValue={toLocal(draft?.closesAt)}
          required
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
      {message && <p>{message}</p>}
    </form>
  );
}
