import { useEffect, useId, useRef, useState } from "react";
import { normalizeTopic } from "../../shared/bankFilter";
import { api } from "../../shared/api";
import { emptyFilter, type useQuestionBank } from "./useQuestionBank";

export function BankControls({
  model,
  disabled = false,
}: {
  model: ReturnType<typeof useQuestionBank>;
  disabled?: boolean;
}) {
  const { bank, filter, search, page, back, forward, loading, refresh } = model;
  const [input, setInput] = useState(filter);
  const [preparing, setPreparing] = useState(false);
  const [message, setMessage] = useState("");
  const topicList = useId();
  const job = useRef<AbortController | null>(null);
  useEffect(() => () => job.current?.abort(), []);
  if (!bank) return null;
  const topics = new Map(
    [...bank.questions, ...bank.pinned].map((q) => [
      normalizeTopic(q.topic),
      q.topic,
    ]),
  );
  function apply(next: typeof input, delay = false) {
    setInput(next);
    search(next, delay);
  }
  async function prepare() {
    const controller = new AbortController();
    job.current = controller;
    setPreparing(true);
    let after = "",
      count = 0;
    try {
      do {
        setMessage("Tayyorlangan savollar — " + count);
        const res = await api(
          "/api/teacher/questions?prepareSearch=1" +
            (after ? "&after=" + after : ""),
          { method: "POST", signal: controller.signal },
        );
        const data = await res.json();
        if (controller.signal.aborted) return;
        if (!res.ok) throw Error();
        count += data.prepared;
        after = data.next;
      } while (after);
      setMessage("Indeks yangilandi. Tayyorlangan savollar — " + count);
      await refresh();
    } catch {
      setMessage("Tayyorlash to‘xtadi. Qayta urinib ko‘ring.");
    } finally {
      setPreparing(false);
    }
  }
  const changed =
    input.q !== filter.q ||
    input.topic !== filter.topic ||
    input.type !== filter.type;
  const locked = loading || changed;
  return (
    <fieldset disabled={disabled || preparing}>
      <legend>Savollarni izlash</legend>
      <label>
        Matn yoki mavzu{" "}
        <input
          type="search"
          maxLength={120}
          value={input.q}
          placeholder="So‘z boshini kiriting"
          onChange={(e) => apply({ ...input, q: e.target.value }, true)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              apply(input);
            }
          }}
        />
      </label>
      <label>
        Aniq mavzu{" "}
        <input
          maxLength={60}
          list={topicList}
          value={input.topic}
          onChange={(e) => apply({ ...input, topic: e.target.value }, true)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              apply(input);
            }
          }}
        />
      </label>
      <datalist id={topicList}>
        {[...topics].map(([key, value]) => (
          <option key={key} value={value} />
        ))}
      </datalist>
      <label>
        Savol turi{" "}
        <select
          value={input.type}
          onChange={(e) => apply({ ...input, type: e.target.value })}
        >
          <option value="">Barcha turlar</option>
          <option value="single">Bitta javob</option>
          <option value="multiple">Bir nechta javob</option>
        </select>
      </label>
      <button type="button" onClick={() => apply(emptyFilter)}>
        Tozalash
      </button>
      <button type="button" disabled={loading} onClick={() => apply(input)}>
        Izlash
      </button>
      {bank.needsSearchIndex && (
        <p role="status">
          Eski savollar sahifalab tekshirilmoqda. Savol yaratish yoki tahrirni
          saqlash uchun avval indeksni tayyorlang.{" "}
          <button type="button" disabled={locked} onClick={prepare}>
            Qidiruv indeksini tayyorlash
          </button>
        </p>
      )}
      {message && <p role="status">{message}</p>}
      <div>
        <button type="button" disabled={locked || page === 1} onClick={back}>
          Oldingi
        </button>{" "}
        {page}-sahifa{" "}
        <button type="button" disabled={locked || !bank.next} onClick={forward}>
          Keyingi
        </button>
      </div>
      {locked ? (
        <p role="status">Avvalgi natijalar ko‘rsatilmoqda.</p>
      ) : (
        !bank.questions.length &&
        !bank.recent && (
          <p>
            {bank.next
              ? "Bu qismda mos savol yo‘q. Keyingi sahifani tekshiring."
              : "Bu sahifada mos savol yo‘q."}
          </p>
        )
      )}
    </fieldset>
  );
}
