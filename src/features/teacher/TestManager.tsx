import { useEffect, useState, type SubmitEvent } from "react";
import { api } from "../../shared/api";
import { TestResults } from "./TestResults";
import { TestControls } from "./TestControls";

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

async function load<T>(path: string): Promise<T> {
  const response = await api(path);
  if (!response.ok) throw new Error();
  return response.json();
}

export function TestManager() {
  const [tests, setTests] = useState<Test[] | null>(null);
  const [open, setOpen] = useState(false);
  const [version, setVersion] = useState(0);
  const [error, setError] = useState("");

  useEffect(() => {
    load<Test[]>("/api/teacher/tests")
      .then(setTests)
      .catch(() => setError("Testlarni yuklab bo'lmadi"));
  }, [version]);

  const [busy, setBusy] = useState(false);
  const [shownId, setShownId] = useState<string | null>(null);

  async function act(id: string, method: "POST" | "DELETE") {
    const question =
      method === "POST" ? "Test e'lon qilinsinmi?" : "Test o'chirilsinmi?";
    if (!confirm(question)) return;
    setBusy(true);
    setError("");
    try {
      const response = await api(`/api/teacher/test?id=${id}`, { method });
      if (!response.ok)
        setError(((await response.json()) as { error: string }).error);
    } catch {
      setError("Server bilan bog'lanib bo'lmadi");
    }
    setVersion((v) => v + 1);
    setBusy(false);
  }

  return (
    <div>
      <h2>Testlarim</h2>
      <button onClick={() => setOpen(!open)}>
        {open ? "Yopish" : "Yangi test"}
      </button>
      {open && (
        <TestForm
          onSaved={() => {
            setOpen(false);
            setVersion((v) => v + 1);
          }}
        />
      )}
      {error && <p>{error}</p>}
      <ul>
        {tests?.map((test) => (
          <li key={test.id}>
            {test.title}, {test.duration} daqiqa,{" "}
            {new Date(test.opensAt).toLocaleString()} (
            {test.status === "draft"
              ? "qoralama"
              : test.status === "cancelled"
                ? "bekor qilingan"
                : "e'lon qilingan"}
            )
            {test.status === "draft" && (
              <>
                {" "}
                <button disabled={busy} onClick={() => act(test.id, "POST")}>
                  E'lon qilish
                </button>
                <button disabled={busy} onClick={() => act(test.id, "DELETE")}>
                  O'chirish
                </button>
              </>
            )}
            {test.status !== "draft" && (
              <>
                {" "}
                <button
                  onClick={() =>
                    setShownId(shownId === test.id ? null : test.id)
                  }
                >
                  Natijalar
                </button>
                {shownId === test.id && <TestResults testId={test.id} />}
              </>
            )}
            {test.status === "published" && (
              <TestControls
                testId={test.id}
                onDone={() => setVersion((v) => v + 1)}
              />
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

function TestForm({ onSaved }: { onSaved: () => void }) {
  const [groups, setGroups] = useState<Group[]>([]);
  const [questions, setQuestions] = useState<Question[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    Promise.all([
      load<Group[]>("/api/teacher/groups"),
      load<Question[]>("/api/teacher/questions"),
    ])
      .then(([g, q]) => {
        setGroups(g);
        setQuestions(q);
      })
      .catch(() => setMessage("Ma'lumotlarni yuklab bo'lmadi"));
  }, []);

  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const opensAt = new Date(String(data.get("opensAt")));
    const closesAt = new Date(String(data.get("closesAt")));

    setBusy(true);
    setMessage("");
    try {
      const response = await api("/api/teacher/tests", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: data.get("title"),
          groupId: data.get("groupId"),
          duration: Number(data.get("duration")),
          opensAt: opensAt.toISOString(),
          closesAt: closesAt.toISOString(),
          shuffle: data.get("shuffle") === "on",
          results: data.get("results"),
          questionIds: selected,
        }),
      });
      if (response.ok) return onSaved();
      setMessage(((await response.json()) as { error: string }).error);
    } catch {
      setMessage("Server bilan bog'lanib bo'lmadi");
    }
    setBusy(false);
  }

  return (
    <form onSubmit={submit}>
      <input name="title" placeholder="Test nomi" maxLength={100} required />
      <select name="groupId" required>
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
          defaultValue={30}
          required
        />
      </label>
      <br />
      <label>
        Ochilish <input name="opensAt" type="datetime-local" required />
      </label>
      <label>
        {" "}
        Yopilish <input name="closesAt" type="datetime-local" required />
      </label>
      <br />
      <label>
        <input name="shuffle" type="checkbox" defaultChecked /> Savol va
        variantlarni aralashtirish
      </label>
      <br />
      <label>
        Natija ko'rinishi{" "}
        <select name="results">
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
