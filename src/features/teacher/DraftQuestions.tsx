import { copyGroups } from "../../shared/questionCopies";
import { BankControls } from "./BankControls";
import { HistoryWarning, QuestionUsage } from "./QuestionUsage";
import {
  useQuestionBank,
  type SelectedQuestion,
  type BankQuestion,
} from "./useQuestionBank";

export interface Selection {
  id: string;
  version?: string;
}

function usableQuestion(
  q?: SelectedQuestion,
): q is SelectedQuestion & { version: string } {
  return !!(q?.version && q.correct.length && !q.issue);
}

function revisionNotice(before: string, after: string) {
  const [q, k] = before.split("|");
  const [nextQ, nextK] = after.split("|");
  if (!k || !nextK) return "Savol yoki kalitni tekshiring";
  if (q === nextQ) return "Javob kaliti yangilangan";
  if (k === nextK) return "Savol yangilangan";
  return "Savol va kalit hujjatlari yangilangan";
}

export function DraftQuestions({
  initial,
  selected,
  onChange,
}: {
  initial: SelectedQuestion[] | null;
  selected: Selection[];
  onChange: (next: Selection[]) => void;
}) {
  const model = useQuestionBank(selected.map((s) => s.id));
  const { bank: full, loading, error, refresh } = model;
  const openBank = (
    <button type="button" disabled={loading} onClick={refresh}>
      {loading
        ? "Yuklanmoqda..."
        : full
          ? "Bankni yangilash"
          : "Test uchun bankni ochish"}
    </button>
  );
  const questions = full ? [...full.pinned, ...full.questions] : initial;
  if (!questions)
    return (
      <section>
        <p role="alert">
          Tanlangan {selected.length} ta savolni tekshirib bo‘lmadi. Tanlov
          saqlanadi. Bankni ochib qayta tekshiring.
        </p>
        {openBank}
        {error && (
          <p role="alert">Bankni yuklab bo‘lmadi. Qayta urinib ko‘ring.</p>
        )}
      </section>
    );
  const bank = new Map<string, SelectedQuestion | BankQuestion>(
    questions.map((q) => [q.id, q]),
  );
  const ids = new Set(selected.map((item) => item.id));
  const available = full?.questions.filter((q) => !ids.has(q.id)) ?? [];
  const rows = selected.map((item) => {
    const question = bank.get(item.id);
    const usable = usableQuestion(question);
    const approved = !!usable && question?.version === item.version;
    return { item, question, usable, approved };
  });
  const { duplicates, similar, conflicts } = copyGroups(
    rows.flatMap(({ question: q, usable }, index) => {
      if (!q || !usable) return [];
      return [
        {
          number: index + 1,
          text: q.text,
          options: q.options.map((o) => o.text),
          answers: q.options
            .filter((o) => q.correct.includes(o.id))
            .map((o) => o.text),
        },
      ];
    }),
  );
  const pending = rows.filter((row) => row.question && !row.approved).length;
  const missing = rows.filter((row) => !row.question).length;

  function choose(id: string, index = selected.length) {
    const q = bank.get(id);
    if (!usableQuestion(q)) return;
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
      {openBank}
      {!full && (
        <p>
          Savol qo‘shish, almashtirish yoki foydalanish tarixini ko‘rish uchun
          bankni oching.
        </p>
      )}
      {error && <p role="alert">{error} Tanlov o‘zgarmadi.</p>}
      {full?.incomplete && <HistoryWarning />}
      {pending + missing > 0 && (
        <p role="status">
          Tasdiqlangan: {selected.length - pending - missing}. Tekshirish kerak:{" "}
          {pending}. O'chirilgan: {missing}. E'lon qilishdan avval ro'yxatni
          tekshiring.
        </p>
      )}
      {conflicts.map((numbers) => (
        <p role="alert" key={numbers[0]}>
          Kalitlar zid — {numbers.join(", ")}. Qoralamani saqlash mumkin. E’lon
          qilishdan oldin kalitlarni tekshiring yoki nusxani olib tashlang.
        </p>
      ))}
      {duplicates.map((numbers) => (
        <p role="status" key={numbers[0]}>
          Takrorlangan savollar — {numbers.join(", ")}. Har biriga alohida ball
          beriladi.
        </p>
      ))}
      {similar.map((numbers) => (
        <p role="status" key={numbers[0]}>
          O‘xshash savollar — {numbers.join(", ")}. Matn va variantlarni
          solishtiring.
        </p>
      ))}
      <ol style={{ listStylePosition: "inside" }}>
        {rows.map(({ item, question, usable, approved }, index) => (
          <li key={item.id}>
            {question ? (
              <>
                <strong>{question.topic}</strong> — {question.text}
                {full && "usage" in question && (
                  <QuestionUsage
                    refresh={refresh}
                    key={question.id + (question.snapshot ?? full.snapshot)}
                    question={question}
                    snapshot={question.snapshot ?? full.snapshot}
                  />
                )}
                {approved && (
                  <details>
                    <summary>Variantlar va kalit</summary>
                    <ul>
                      {question.options.map((o) => (
                        <li key={o.id}>
                          {o.text}
                          {question.correct.includes(o.id) && " (to‘g‘ri)"}
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
                {!usable ? (
                  <p>
                    {question.issue ?? "Javob kaliti topilmadi."} Savolni bankda
                    tuzating yoki almashtiring.
                  </p>
                ) : (
                  !approved && (
                    <div>
                      <strong>
                        {item.version
                          ? revisionNotice(item.version, question.version!)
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
                  <option key={q.id} value={q.id} disabled={!usableQuestion(q)}>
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
      {full && <h3>Savollar banki</h3>}
      <BankControls model={model} />
      {selected.length >= 100 && (
        <p>Ko'pi bilan 100 ta savol tanlash mumkin.</p>
      )}
      {full &&
        available.map((q) => (
          <div key={q.id}>
            <button
              type="button"
              disabled={selected.length >= 100 || !usableQuestion(q)}
              onClick={() => choose(q.id)}
            >
              Qo'shish
            </button>{" "}
            <strong>{q.topic}</strong> — {q.text}
            <QuestionUsage
              refresh={refresh}
              key={q.id + full.snapshot}
              question={q}
              snapshot={full.snapshot}
            />
            {!usableQuestion(q) && (
              <span> {q.issue ?? "Javob kaliti topilmadi."}</span>
            )}
          </div>
        ))}
    </section>
  );
}
