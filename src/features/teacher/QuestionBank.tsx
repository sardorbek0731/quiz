import { useEffect, useState } from "react";
import { api } from "../../shared/api";
import {
  QuestionUsage,
  HistoryWarning,
  type Bank,
  type UsageQuestion,
} from "./QuestionUsage";

interface Question extends UsageQuestion {
  topic: string;
  text: string;
  type: "single" | "multiple";
  options: { id: string; text: string }[];
  correct: string[];
}

export function QuestionBank() {
  const [bank, setBank] = useState<Bank<Question> | null>(null);
  const questions = bank?.questions;
  const [version, setVersion] = useState(0);
  const [editing, setEditing] = useState<Question | null>(null);
  const [topic, setTopic] = useState("");
  const [text, setText] = useState("");
  const [type, setType] = useState<Question["type"]>("single");
  const [options, setOptions] = useState(["", ""]);
  const [correct, setCorrect] = useState<number[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  useEffect(() => {
    let active = true;
    api("/api/teacher/questions?summary=1", { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error();
        const rows = await response.json();
        if (active) setBank(rows);
      })
      .catch(() => {
        if (active) setMessage("Savollarni yuklab bo'lmadi");
      });
    return () => {
      active = false;
    };
  }, [version]);

  async function prepareIndex() {
    setBusy(true);
    let after: string | null = null;
    let prepared = 0,
      skipped = 0;
    try {
      do {
        setMessage("Tarix tayyorlanmoqda. Yangilangan testlar — " + prepared);
        const params = new URLSearchParams({
          prepareIndex: "1",
          ...(after && { after }),
        });
        const response = await api("/api/teacher/questions?" + params, {
          method: "POST",
        });
        const data = await response.json();
        if (!response.ok) {
          setMessage(data.error);
          return;
        }
        prepared += data.prepared;
        skipped += data.skipped;
        after = data.next;
      } while (after);
      setMessage(
        "Indeksi yangilangan testlar — " +
          prepared +
          (skipped ? ". Tekshirish kerak bo‘lgan testlar — " + skipped : ""),
      );
    } catch {
      setMessage("Tayyorlash yakunlanmadi. Qayta urinib ko‘ring.");
    } finally {
      setBusy(false);
      setVersion((v) => v + 1);
    }
  }

  function resetForm() {
    setEditing(null);
    setText("");
    setOptions(["", ""]);
    setCorrect([]);
  }

  function startEdit(question: Question) {
    setEditing(question);
    setTopic(question.topic);
    setText(question.text);
    setType(question.type);
    setOptions(question.options.map((o) => o.text));
    setCorrect(
      question.options.flatMap((o, i) =>
        question.correct.includes(o.id) ? [i] : [],
      ),
    );
    setMessage("");
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function toggle(index: number) {
    if (type === "single") return setCorrect([index]);
    setCorrect((current) =>
      current.includes(index)
        ? current.filter((i) => i !== index)
        : [...current, index],
    );
  }

  function removeOption(index: number) {
    setOptions(options.filter((_, i) => i !== index));
    setCorrect(
      correct.filter((i) => i !== index).map((i) => (i > index ? i - 1 : i)),
    );
  }

  async function showError(response: Response) {
    const data = (await response.json()) as { error: string };
    setMessage(data.error);
    // Ro'yxat yangilansa ham, tahrirdagi matn o'z versiyasida qoladi.
    if (response.status === 409 || response.status === 404)
      setVersion((v) => v + 1);
  }

  async function save() {
    if (!correct.length) return setMessage("To'g'ri javobni belgilang");
    setBusy(true);
    setMessage("");
    try {
      const response = await api(
        editing
          ? `/api/teacher/questions?id=${editing.id}`
          : "/api/teacher/questions",
        {
          method: editing ? "PUT" : "POST",
          headers: {
            "Content-Type": "application/json",
            ...(editing && { "X-Question-Revision": editing.revision }),
          },
          body: JSON.stringify({ topic, text, type, options, correct }),
        },
      );
      if (response.ok) {
        resetForm();
        setMessage("Savol saqlandi ✅");
        setVersion((v) => v + 1);
      } else {
        await showError(response);
      }
    } catch {
      setMessage("Server bilan bog'lanib bo'lmadi");
    }
    setBusy(false);
  }

  async function remove({ id, revision }: Question) {
    if (!confirm("Savol o'chirilsinmi?")) return;
    setBusy(true);
    try {
      const response = await api(`/api/teacher/questions?id=${id}`, {
        method: "DELETE",
        headers: { "X-Question-Revision": revision },
      });
      if (response.ok) {
        if (editing?.id === id) resetForm();
        setMessage("Savol o'chirildi");
        setVersion((v) => v + 1);
      } else {
        await showError(response);
      }
    } catch {
      setMessage("Savol o'chirilmadi");
    }
    setBusy(false);
  }

  return (
    <div>
      <h2>{editing ? "Savolni tahrirlash" : "Yangi savol"}</h2>
      <input
        disabled={busy}
        placeholder="Mavzu"
        value={topic}
        maxLength={60}
        onChange={(e) => setTopic(e.target.value)}
      />
      <br />
      <textarea
        disabled={busy}
        placeholder="Savol matni"
        value={text}
        maxLength={1000}
        onChange={(e) => setText(e.target.value)}
      />
      <br />
      <select
        disabled={busy}
        value={type}
        onChange={(e) => {
          setType(e.target.value as Question["type"]);
          setCorrect([]);
        }}
      >
        <option value="single">Bitta to'g'ri javob</option>
        <option value="multiple">Bir nechta to'g'ri javob</option>
      </select>

      {options.map((option, index) => (
        <div key={index}>
          <input
            disabled={busy}
            type={type === "single" ? "radio" : "checkbox"}
            checked={correct.includes(index)}
            onChange={() => toggle(index)}
          />
          <input
            disabled={busy}
            placeholder={`${index + 1}-variant`}
            value={option}
            maxLength={300}
            onChange={(e) =>
              setOptions(
                options.map((o, i) => (i === index ? e.target.value : o)),
              )
            }
          />
          {options.length > 2 && (
            <button disabled={busy} onClick={() => removeOption(index)}>
              ✕
            </button>
          )}
        </div>
      ))}

      <button
        disabled={busy || options.length >= 6}
        onClick={() => setOptions([...options, ""])}
      >
        Variant qo'shish
      </button>
      <button disabled={busy} onClick={save}>
        {busy ? "Kutilmoqda..." : "Savolni saqlash"}
      </button>
      {editing && (
        <button disabled={busy} onClick={resetForm}>
          Bekor qilish
        </button>
      )}
      {message && <p>{message}</p>}

      <h2>Savollar banki ({questions?.length ?? "..."})</h2>
      {bank?.incomplete && <HistoryWarning />}
      {bank?.needsIndex && (
        <div>
          <p>
            Eski testlar uchun qidiruv sekinroq ishlaydi. Indeks tayyorlangach,
            boshqa oynalarda ochilgan testlarni yangilang.
          </p>
          <button type="button" disabled={busy} onClick={prepareIndex}>
            Eski testlar indeksini tayyorlash
          </button>
        </div>
      )}
      <ul>
        {questions?.map((question) => (
          <li key={question.id}>
            <strong>{question.topic}:</strong> {question.text}{" "}
            {bank && (
              <QuestionUsage
                key={bank.snapshot}
                question={question}
                snapshot={bank.snapshot}
              />
            )}
            <button disabled={busy} onClick={() => startEdit(question)}>
              Tahrirlash
            </button>
            <button disabled={busy} onClick={() => remove(question)}>
              O'chirish
            </button>
            <ul>
              {question.options.map((option) => (
                <li key={option.id}>
                  {option.text} {question.correct.includes(option.id) && "✅"}
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
    </div>
  );
}
