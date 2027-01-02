import { keyPolicy, multipleHint } from "../../shared/keyPolicy";
import { useState } from "react";
import { api } from "../../shared/api";
import { creationRequest } from "../../shared/creationRequest";
import { auth } from "../../shared/firebase";
import { useAuth } from "../auth/authContext";
import { QuestionUsage, HistoryWarning } from "./QuestionUsage";
import {
  useQuestionBank,
  type BankQuestion as Question,
} from "./useQuestionBank";

export function QuestionBank() {
  const { user } = useAuth();
  const [conflict, setConflict] = useState<ReturnType<
    typeof creationRequest
  > | null>(null);
  const { bank, loading, error, refresh } = useQuestionBank();
  const questions = bank?.questions;
  const [editing, setEditing] = useState<Question | null>(null);
  const [topic, setTopic] = useState("");
  const [text, setText] = useState("");
  const [type, setType] = useState<Question["type"]>("single");
  const [options, setOptions] = useState(["", ""]);
  const [correct, setCorrect] = useState<number[]>([]);
  const [writing, setWriting] = useState(false);
  const busy = writing || loading;
  const [message, setMessage] = useState("");

  async function prepareIndex() {
    setWriting(true);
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
      setWriting(false);
      void refresh();
    }
  }

  function resetForm() {
    setConflict(null);
    setEditing(null);
    setText("");
    setOptions(["", ""]);
    setCorrect([]);
  }

  function startEdit(question: Question) {
    setConflict(null);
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
    if (response.status === 409 || response.status === 404) void refresh();
  }

  async function save() {
    if (!correct.length) return setMessage("To'g'ri javobni belgilang");
    const policy = keyPolicy(type, correct.length, options.length);
    if (policy === "one") return setMessage(multipleHint);
    const confirmAll = policy === "all";
    if (
      confirmAll &&
      !confirm(
        "Barcha variantlar to‘g‘ri deb belgilangan. Shu kalitni saqlaysizmi?",
      )
    )
      return;
    if (!user || auth.currentUser !== user)
      return setMessage("Tizimga qayta kiring.");
    // Keep one outstanding save per teacher in this tab, even when the
    // form is retyped after a reload. Never store questions or keys.
    const creation = editing
      ? null
      : creationRequest("question:" + user.uid, true);
    setWriting(true);
    setConflict(null);
    setMessage("");
    try {
      const response = await api(
        editing
          ? `/api/teacher/questions?id=${editing.id}`
          : "/api/teacher/questions",
        {
          method: editing ? "PUT" : "POST",
          signal: AbortSignal.timeout(15000),
          headers: {
            "Content-Type": "application/json",
            ...(creation && { "X-Question-Request": creation.requestId }),
            ...(editing && { "X-Question-Revision": editing.revision }),
          },
          body: JSON.stringify({
            topic,
            text,
            type,
            options,
            correct,
            confirmAll,
          }),
        },
      );
      if (response.ok) {
        const data = await response.json();
        if (
          typeof data?.id !== "string" ||
          !data.id ||
          (editing && data.id !== editing.id)
        )
          throw Error();
        creation?.finish();
        resetForm();
        setMessage(
          creation && data.resumed
            ? "Savol avval saqlangan. Nusxa yaratilmadi."
            : "Savol saqlandi ✅",
        );
        if (bank) void refresh();
      } else {
        if (creation && response.status === 409) setConflict(creation);
        await showError(response);
      }
    } catch {
      setMessage(
        creation
          ? "Saqlash tasdiqlanmadi. Shu oynada savolni o‘zgartirmay qayta yuboring."
          : "Tahrir tasdiqlanmadi. Bankni tekshiring.",
      );
    }
    setWriting(false);
  }

  async function remove({ id, revision }: Question) {
    if (!confirm("Savol o'chirilsinmi?")) return;
    setWriting(true);
    try {
      const response = await api(`/api/teacher/questions?id=${id}`, {
        method: "DELETE",
        headers: { "X-Question-Revision": revision },
      });
      if (response.ok) {
        if (editing?.id === id) resetForm();
        setMessage("Savol o'chirildi");
        void refresh();
      } else {
        await showError(response);
      }
    } catch {
      setMessage("Savol o'chirilmadi");
    }
    setWriting(false);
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
      {message && <p role="status">{message}</p>}
      {conflict && (
        <button
          disabled={busy}
          onClick={() => {
            conflict.finish();
            setConflict(null);
            setMessage("Endi «Savolni saqlash» alohida savol yaratadi.");
          }}
        >
          Alohida savol yaratishga o‘tish
        </button>
      )}

      <h2>Savollar banki{questions && ` (${questions.length})`}</h2>
      <button type="button" disabled={busy} onClick={refresh}>
        {loading
          ? "Yuklanmoqda..."
          : bank
            ? "Savollar ro‘yxatini yangilash"
            : "Savollar bankini ochish"}
      </button>
      {error && (
        <p role="alert">Bankni yuklab bo‘lmadi. Qayta urinib ko‘ring.</p>
      )}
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
