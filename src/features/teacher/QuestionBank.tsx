import { useEffect, useState } from "react";
import { api } from "../../shared/api";
import { QuestionUsage, type Usage } from "./QuestionUsage";

interface Question {
  usage: Usage[];
  id: string;
  topic: string;
  text: string;
  type: "single" | "multiple";
  options: { id: string; text: string }[];
  correct: string[];
}

export function QuestionBank() {
  const [questions, setQuestions] = useState<Question[] | null>(null);
  const [version, setVersion] = useState(0);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [topic, setTopic] = useState("");
  const [text, setText] = useState("");
  const [type, setType] = useState<Question["type"]>("single");
  const [options, setOptions] = useState(["", ""]);
  const [correct, setCorrect] = useState<number[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  useEffect(() => {
    api("/api/teacher/questions")
      .then(async (response) => {
        if (!response.ok) throw new Error();
        setQuestions(await response.json());
      })
      .catch(() => setMessage("Savollarni yuklab bo'lmadi"));
  }, [version]);

  function resetForm() {
    setEditingId(null);
    setText("");
    setOptions(["", ""]);
    setCorrect([]);
  }

  function startEdit(question: Question) {
    setEditingId(question.id);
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

  async function save() {
    if (!correct.length) return setMessage("To'g'ri javobni belgilang");
    setBusy(true);
    setMessage("");
    try {
      const response = await api(
        editingId
          ? `/api/teacher/questions?id=${editingId}`
          : "/api/teacher/questions",
        {
          method: editingId ? "PUT" : "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ topic, text, type, options, correct }),
        },
      );
      if (response.ok) {
        resetForm();
        setMessage("Savol saqlandi ✅");
        setVersion((v) => v + 1);
      } else {
        const data = (await response.json()) as { error: string };
        setMessage(data.error);
      }
    } catch {
      setMessage("Server bilan bog'lanib bo'lmadi");
    }
    setBusy(false);
  }

  async function remove(id: string) {
    if (!confirm("Savol o'chirilsinmi?")) return;
    setBusy(true);
    try {
      const response = await api(`/api/teacher/questions?id=${id}`, {
        method: "DELETE",
      });
      if (!response.ok) throw new Error();
      if (editingId === id) resetForm();
      setMessage("Savol o'chirildi");
      setVersion((v) => v + 1);
    } catch {
      setMessage("Savol o'chirilmadi");
    }
    setBusy(false);
  }

  return (
    <div>
      <h2>{editingId ? "Savolni tahrirlash" : "Yangi savol"}</h2>
      <input
        placeholder="Mavzu"
        value={topic}
        maxLength={60}
        onChange={(e) => setTopic(e.target.value)}
      />
      <br />
      <textarea
        placeholder="Savol matni"
        value={text}
        maxLength={1000}
        onChange={(e) => setText(e.target.value)}
      />
      <br />
      <select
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
            type={type === "single" ? "radio" : "checkbox"}
            checked={correct.includes(index)}
            onChange={() => toggle(index)}
          />
          <input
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
            <button onClick={() => removeOption(index)}>✕</button>
          )}
        </div>
      ))}

      <button
        disabled={options.length >= 6}
        onClick={() => setOptions([...options, ""])}
      >
        Variant qo'shish
      </button>
      <button disabled={busy} onClick={save}>
        {busy ? "Kutilmoqda..." : "Savolni saqlash"}
      </button>
      {editingId && <button onClick={resetForm}>Bekor qilish</button>}
      {message && <p>{message}</p>}

      <h2>Savollar banki ({questions?.length ?? "..."})</h2>
      <ul>
        {questions?.map((question) => (
          <li key={question.id}>
            <strong>{question.topic}:</strong> {question.text}{" "}
            <QuestionUsage usage={question.usage} />
            <button disabled={busy} onClick={() => startEdit(question)}>
              Tahrirlash
            </button>
            <button disabled={busy} onClick={() => remove(question.id)}>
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
