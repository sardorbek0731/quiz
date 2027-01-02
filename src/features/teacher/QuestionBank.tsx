import { copyIdentity, similarStem } from "../../shared/questionCopies";
import { BankControls } from "./BankControls";
import { keyPolicy, multipleHint } from "../../shared/keyPolicy";
import { useEffect, useState, useRef } from "react";
import { api } from "../../shared/api";
import { creationRequest } from "../../shared/creationRequest";
import { auth } from "../../shared/firebase";
import { useAuth } from "../auth/authContext";
import { QuestionUsage, HistoryWarning } from "./QuestionUsage";
import {
  useQuestionBank,
  type BankQuestion as Question,
} from "./useQuestionBank";

type CopyReview = {
  token: string;
  identical: boolean;
  sameAnswer: boolean | null;
  question: Pick<Question, "topic" | "text" | "options" | "correct">;
  error: string;
};

export function QuestionBank() {
  const [review, setReview] = useState<CopyReview | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (review) dialog.current?.showModal();
  }, [review]);
  const { user } = useAuth();
  const [conflict, setConflict] = useState<ReturnType<
    typeof creationRequest
  > | null>(null);
  const [editing, setEditing] = useState<Question | null>(null);
  const model = useQuestionBank(editing ? [editing.id] : []);
  const { bank, loading, error, refresh, forgetQuestion } = model;
  const questions = bank?.recent
    ? [bank.recent, ...bank.questions]
    : bank?.questions;
  const [topic, setTopic] = useState("");
  const [defaults, setDefaults] = useState({ topic: "", type: "single" });
  const [text, setText] = useState("");
  const [type, setType] = useState<Question["type"]>("single");
  const [options, setOptions] = useState(["", ""]);
  const [correct, setCorrect] = useState<number[]>([]);
  const [writing, setWriting] = useState(false);
  const busy = writing || loading;
  const [message, setMessage] = useState("");

  const latest = [...(questions ?? []), ...(bank?.pinned ?? [])].find(
    (q) => q.id === editing?.id,
  );
  const stale = editing && bank && editing.revision !== latest?.revision;
  function differences(q: Question) {
    return [
      topic.trim() !== q.topic && "mavzu",
      text.trim() !== q.text && "savol matni",
      type !== q.type && "savol turi",
      (options.length !== q.options.length ||
        options.some((v, i) => v.trim() !== q.options[i]?.text)) &&
        "variantlar",
      (correct.length !== q.correct.length ||
        correct.some((i) => !q.correct.includes(q.options[i]?.id))) &&
        "javob kaliti",
    ].filter(Boolean);
  }
  const dirty = editing
    ? differences(editing).length > 0
    : !!(
        topic !== defaults.topic ||
        type !== defaults.type ||
        text ||
        options.some(Boolean) ||
        correct.length ||
        options.length > 2
      );
  useEffect(() => {
    if (!dirty) return;
    function warn(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = true;
    }
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  function discard() {
    return !dirty || confirm("Saqlanmagan o‘zgarishlar bekor qilinsinmi?");
  }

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
    setDefaults({ topic, type });
    setConflict(null);
    setEditing(null);
    setText("");
    setOptions(["", ""]);
    setCorrect([]);
  }

  function startEdit(question: Question) {
    if (!discard()) return;
    setConflict(null);
    setEditing(question);
    setTopic(question.topic);
    setText(question.text);
    setType(question.type === "multiple" ? "multiple" : "single");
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

  async function save(copyConsent?: string) {
    setReview(null);
    if (!correct.length) return setMessage("To'g'ri javobni belgilang");
    const policy = keyPolicy(type, correct.length, options.length);
    if (policy === "one") return setMessage(multipleHint);
    const confirmAll = policy === "all";
    if (
      confirmAll &&
      !copyConsent &&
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
    const exact = copyIdentity(text, options);
    const stem = similarStem(text);
    // Older bank rows may predate the indexed comparison fields.
    let copyHint: string | undefined;
    for (const q of questions ?? []) {
      if (q.id === editing?.id || similarStem(q.text) !== stem) continue;
      copyHint ??= q.id;
      if (
        copyIdentity(
          q.text,
          q.options.map((o) => o.text),
        ) === exact
      ) {
        copyHint = q.id;
        break;
      }
    }
    const send = (check = false) =>
      api(
        editing
          ? `/api/teacher/questions?id=${editing.id}`
          : "/api/teacher/questions",
        {
          method: editing ? "PUT" : "POST",
          signal: AbortSignal.timeout(15000),
          headers: {
            "Content-Type": "application/json",
            ...(check && { "X-Check-Only": "1" }),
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
            copyHint,
            copyConsent,
          }),
        },
      );
    try {
      let response = await send().catch(() => null);
      if (
        editing &&
        (!response || response.status >= 500) &&
        auth.currentUser === user
      )
        response = await send(true);
      if (!response) throw Error();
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
          editing && data.resumed
            ? "Bu tahrir bankda saqlangan."
            : creation && data.resumed
              ? "Savol avval saqlangan. Nusxa yaratilmadi."
              : "Savol saqlandi ✅",
        );
        if (bank) await model.refreshSaved(data.id);
      } else {
        if (response.status === 409) {
          const data = await response.clone().json();
          if (data.code === "BANK_COPY") {
            setReview(data);
            return;
          }
          if (data.code === "BANK_INDEX") {
            setMessage(data.error);
            void refresh();
            return;
          }
          if (data.code === "COPY_CHANGED") {
            setMessage(data.error);
            return;
          }
        }
        if (creation && response.status === 409) setConflict(creation);
        await showError(response);
      }
    } catch {
      setMessage(
        creation
          ? "Saqlash tasdiqlanmadi. Shu oynada savolni o‘zgartirmay qayta yuboring."
          : "Tahrir tasdiqlanmadi. Bankni tekshiring.",
      );
    } finally {
      setWriting(false);
    }
  }

  async function remove({ id, revision, topic, text }: Question) {
    const keepEdit = editing?.id === id && dirty;
    if (
      !confirm(
        [
          "Savol bankdan o‘chirilsinmi?",
          topic + " — " + text,
          "Savol va kalitni bankdan tiklab bo‘lmaydi.",
          "Bu savol tanlangan qoralamalarda uni almashtirish yoki olib tashlash kerak bo‘ladi.",
          "Nashr qilingan testlar va natijalar saqlanadi.",
          ...(keepEdit ? ["Saqlanmagan tahriringiz shu oynada qoladi."] : []),
        ].join("\n\n"),
      )
    )
      return;
    if (!user || auth.currentUser !== user)
      return setMessage("Tizimga qayta kiring.");
    setWriting(true);
    setMessage("");
    const send = async (check: boolean) => {
      const response = await api(
        "/api/teacher/questions?id=" + id + (check ? "&deletion=1" : ""),
        {
          method: check ? "GET" : "DELETE",
          cache: "no-store",
          signal: AbortSignal.timeout(15000),
          headers: { "X-Question-Revision": revision },
        },
      );
      if (!response.ok) {
        if (response.status >= 500) throw Error();
        await showError(response);
        return;
      }
      const data = await response.json();
      if (data?.id !== id || typeof data.ok !== "boolean") throw Error();
      if (!data.ok) {
        setMessage(data.error);
        return;
      }
      forgetQuestion(id);
      if (editing?.id === id && !keepEdit) resetForm();
      setMessage(
        data.resumed ? "Savol avval o‘chirilgan." : "Savol bankdan o‘chirildi.",
      );
    };
    try {
      await send(false);
    } catch {
      try {
        if (auth.currentUser !== user) throw Error();
        await send(true);
      } catch {
        setMessage("O‘chirish tasdiqlanmadi. Bankni yangilab tekshiring.");
      }
    } finally {
      setWriting(false);
    }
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
      <button disabled={busy || !!(editing && !dirty)} onClick={() => save()}>
        {busy ? "Kutilmoqda..." : "Savolni saqlash"}
      </button>
      {editing && (
        <button
          disabled={busy}
          onClick={() => {
            if (discard()) {
              resetForm();
              setMessage("");
            }
          }}
        >
          Bekor qilish
        </button>
      )}
      {review && (
        <dialog
          ref={dialog}
          aria-label="Bankdagi savol bilan solishtirish"
          style={{ overflowWrap: "anywhere" }}
          onCancel={() => setReview(null)}
        >
          <h3>{review.error}</h3>
          <p>
            {review.question.topic} — {review.question.text}
          </p>
          <ol>
            {review.question.options.map((o, i) => (
              <li key={i}>
                {o.text}
                {review.question.correct.includes(o.id) && " (to‘g‘ri)"}
              </li>
            ))}
          </ol>
          <p>
            {!review.identical
              ? "Bu savollar mustaqil baholanadi."
              : review.sameAnswer === null
                ? "Kalitni tekshiring."
                : review.sameAnswer
                  ? "To‘g‘ri javoblar mos."
                  : "Kalitlar zid. Ikkalasini bitta testda e’lon qilib bo‘lmaydi."}
          </p>
          <button type="button" onClick={() => setReview(null)}>
            Tahrirga qaytish
          </button>{" "}
          <button
            type="button"
            disabled={busy}
            onClick={() => save(review.token)}
          >
            {editing ? "Tahrirni tasdiqlash" : "Alohida nusxa yaratish"}
          </button>
        </dialog>
      )}
      {stale && (
        <section role="alert">
          {latest ? (
            <>
              <h3>Bankdagi yangi versiya</h3>
              <p>
                {latest.topic} — {latest.text} (
                {latest.type === "single" ? "Bitta javob" : "Bir nechta javob"})
              </p>
              <ol>
                {latest.options.map((o) => (
                  <li key={o.id}>
                    {o.text}
                    {latest.correct.includes(o.id) && " (to‘g‘ri)"}
                  </li>
                ))}
              </ol>
              <p>
                Tahriringizdan farqi —{" "}
                {differences(latest).join(", ") || "farq yo‘q"}
              </p>
              <button disabled={busy} onClick={() => startEdit(latest)}>
                Bankdagi versiyani olish
              </button>
            </>
          ) : (
            <p>
              Savol bankda topilmadi. Tahriringiz shu oynada saqlanib turibdi.
            </p>
          )}
          <button
            disabled={busy}
            onClick={() => {
              setEditing(null);
              setMessage(
                "Tahrir shu oynada qoldi. Saqlash tugmasi yangi savol yaratadi.",
              );
            }}
          >
            Alohida savol sifatida tahrirlash
          </button>
        </section>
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

      <h2>Savollar banki</h2>
      <button type="button" disabled={busy} onClick={refresh}>
        {loading
          ? "Yuklanmoqda..."
          : bank
            ? "Savollar ro‘yxatini yangilash"
            : "Savollar bankini ochish"}
      </button>
      {error && <p role="alert">{error}</p>}
      <BankControls model={model} disabled={writing} />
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
            {bank?.recent?.id === question.id && (
              <strong>Oxirgi saqlangan savol · </strong>
            )}
            <strong>{question.topic}:</strong> {question.text}{" "}
            {question.issue && (
              <p role="status">
                {question.issue} Savolni nashrdan oldin tuzating.
              </p>
            )}
            {bank && (
              <QuestionUsage
                refresh={refresh}
                key={question.snapshot ?? bank.snapshot}
                question={question}
                snapshot={question.snapshot ?? bank.snapshot}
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
