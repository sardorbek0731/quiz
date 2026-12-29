import { QuestionUsage, type UsageQuestion } from "./QuestionUsage";

export interface BankQuestion extends UsageQuestion {
  topic: string;
  text: string;
  options: { id: string; text: string }[];
  correct: string[];
  version: string | null;
}

export interface Selection {
  id: string;
  version?: string;
}

export function DraftQuestions({
  questions,
  snapshot,
  selected,
  onChange,
}: {
  questions: BankQuestion[];
  snapshot: string;
  selected: Selection[];
  onChange: (next: Selection[]) => void;
}) {
  const bank = new Map(questions.map((q) => [q.id, q]));
  const ids = new Set(selected.map((item) => item.id));
  const available = questions.filter((q) => !ids.has(q.id));
  const rows = selected.map((item) => {
    const question = bank.get(item.id);
    const usable = question?.version && question.correct.length;
    const approved = !!usable && question?.version === item.version;
    return { item, question, usable, approved };
  });
  const pending = rows.filter((row) => row.question && !row.approved).length;
  const missing = rows.filter((row) => !row.question).length;

  function choose(id: string, index = selected.length) {
    const q = bank.get(id);
    if (!q?.version || !q.correct.length) return;
    const next = [...selected];
    next[index] = { id, version: q.version };
    onChange(next);
  }

  function move(index: number, step: -1 | 1) {
    const next = [...selected];
    const target = index + step;
    [next[index], next[target]] = [next[target], next[index]];
    onChange(next);
  }

  return (
    <section>
      <h3>Tanlangan savollar ({selected.length}/100)</h3>
      {pending + missing > 0 && (
        <p role="status">
          Tasdiqlangan: {selected.length - pending - missing}. Tekshirish kerak:{" "}
          {pending}. O'chirilgan: {missing}. E'lon qilishdan avval ro'yxatni
          tekshiring.
        </p>
      )}
      <ol style={{ listStylePosition: "inside" }}>
        {rows.map(({ item, question, usable, approved }, index) => (
          <li key={item.id}>
            {question ? (
              <>
                <strong>{question.topic}</strong> — {question.text}
                <QuestionUsage
                  key={question.id + snapshot}
                  question={question}
                  snapshot={snapshot}
                />
                {!usable ? (
                  <p>
                    Javob kaliti topilmadi. Savolni bankda tuzating yoki
                    almashtiring.
                  </p>
                ) : (
                  !approved && (
                    <div>
                      <strong>
                        {item.version
                          ? "Savol yoki kalit o'zgargan"
                          : "Tekshirish kerak"}
                      </strong>
                      <ul style={{ listStylePosition: "inside" }}>
                        {question.options.map((option) => (
                          <li key={option.id}>
                            {option.text}
                            {question.correct.includes(option.id) &&
                              " (to'g'ri)"}
                          </li>
                        ))}
                      </ul>
                      <button
                        type="button"
                        onClick={() => choose(item.id, index)}
                      >
                        Ushbu versiyani tasdiqlash
                      </button>
                    </div>
                  )
                )}
              </>
            ) : (
              <strong>Bankdan o'chirilgan savol ({item.id.slice(0, 8)})</strong>
            )}{" "}
            {!approved && available.length > 0 && (
              <select
                aria-label={`${index + 1}-savolni almashtirish`}
                value=""
                onChange={(e) => choose(e.target.value, index)}
              >
                <option value="">Almashtirish</option>
                {available.map((q) => (
                  <option
                    key={q.id}
                    value={q.id}
                    disabled={!q.version || !q.correct.length}
                  >
                    {q.topic} — {q.text}
                  </option>
                ))}
              </select>
            )}
            <button
              type="button"
              disabled={index === 0}
              aria-label={`${index + 1}-savolni yuqoriga ko'chirish`}
              onClick={() => move(index, -1)}
            >
              ↑ Yuqoriga
            </button>
            <button
              type="button"
              disabled={index === selected.length - 1}
              aria-label={`${index + 1}-savolni pastga ko'chirish`}
              onClick={() => move(index, 1)}
            >
              ↓ Pastga
            </button>
            <button
              type="button"
              onClick={() => onChange(selected.filter((s) => s.id !== item.id))}
            >
              Tanlovdan olib tashlash
            </button>
          </li>
        ))}
      </ol>
      <h3>Savollar banki</h3>
      {!questions.length && <p>Hozircha savol yo'q.</p>}
      {selected.length >= 100 && (
        <p>Ko'pi bilan 100 ta savol tanlash mumkin.</p>
      )}
      {available.map((q) => (
        <div key={q.id}>
          <button
            type="button"
            disabled={selected.length >= 100 || !q.version || !q.correct.length}
            onClick={() => choose(q.id)}
          >
            Qo'shish
          </button>{" "}
          <strong>{q.topic}</strong> — {q.text}
          <QuestionUsage
            key={q.id + snapshot}
            question={q}
            snapshot={snapshot}
          />
          {(!q.version || !q.correct.length) && " (kalit topilmadi)"}
        </div>
      ))}
    </section>
  );
}
