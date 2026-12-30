import { useEffect, useRef, useState } from "react";

const labels = {
  extend: "Muddatni uzaytirish",
  shorten: "Muddatni qisqartirish",
  reopen: "Testni qayta ochish",
};

export type ScheduleWindow = "scheduled" | "open" | "closed";
export interface ScheduleChange {
  action: keyof typeof labels;
  window: ScheduleWindow;
  closesAt: string;
  reason?: string;
  confirmation?: string;
}

export interface ScheduleReview extends ScheduleChange {
  confirmation: string;
  title: string;
  groupName?: string;
  groupId: string;
  previousClose: string;
  opensAt: string;
  upcoming: boolean;
  fixed: boolean;
  affected: number;
}

export function ScheduleForm({
  window,
  previousClose,
  busy,
  onReview,
}: {
  window: ScheduleWindow;
  previousClose: string;
  busy: boolean;
  onReview: (change: ScheduleChange) => void;
}) {
  const [value, setValue] = useState("");
  const next = Date.parse(value);
  const old = Date.parse(previousClose);
  const actions: ScheduleChange["action"][] =
    window === "closed" ? ["reopen"] : ["extend", "shorten"];
  return (
    <div>
      <label>
        Yangi yopilish vaqti{" "}
        <input
          type="datetime-local"
          value={value}
          disabled={busy}
          onChange={(e) => setValue(e.target.value)}
        />
      </label>{" "}
      {actions.map((action) => (
        <button
          type="button"
          key={action}
          disabled={
            busy ||
            !Number.isFinite(next) ||
            (action === "shorten" ? next >= old : next <= old)
          }
          onClick={() =>
            onReview({ action, window, closesAt: new Date(next).toISOString() })
          }
        >
          {labels[action]}
        </button>
      ))}
      {next === old && <p role="status">Yopilish vaqti o‘zgarmadi.</p>}
    </div>
  );
}

const date = (value: string) => new Date(value).toLocaleString();
export function ScheduleReason({
  reason,
  setReason,
}: {
  reason: string;
  setReason: (value: string) => void;
}) {
  return (
    <p>
      <label>
        Sabab (ixtiyoriy, faqat sizga ko‘rinadi){" "}
        <textarea
          maxLength={500}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </label>
    </p>
  );
}

export function ScheduleDialog({
  review,
  details,
  onBack,
  onConfirm,
}: {
  review: ScheduleReview;
  details: string;
  onBack: () => void;
  onConfirm: (reason: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [reason, setReason] = useState("");
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  const label = labels[review.action];
  return (
    <dialog ref={dialog} aria-label={label} onCancel={onBack}>
      <h3>{label}</h3>
      <p>
        “{review.title}” · {details}
      </p>
      <p>Avvalgi yopilish vaqti — {date(review.previousClose)}</p>
      <p>
        <strong>Yangi yopilish vaqti — {date(review.closesAt)}</strong>
      </p>
      {review.upcoming && <p>Kirish {date(review.opensAt)} da ochiladi.</p>}
      {review.action === "reopen" ? (
        <>
          {!review.upcoming && (
            <p>
              <strong>Testga yangi kirish darhol ochiladi.</strong>
            </p>
          )}
          <p>
            Yakunlangan urinishlar qayta boshlanmaydi. Avval boshlangan
            urinishlarning muddatlari va e’lon qilingan ballar saqlanadi.
          </p>
          <p>Qayta ishlash uchun alohida ruxsat kerak.</p>
        </>
      ) : (
        !review.upcoming &&
        (review.fixed ? (
          <>
            <p>
              Muddati{" "}
              {review.action === "shorten" ? "qisqaradigan" : "uzayadigan"} faol
              urinishlar — {review.affected} ta.
            </p>
            <p>
              Oddiy urinishlar test davomiyligi bilan cheklanadi. Berilgan
              qo‘shimcha vaqt va maxsus ruxsatlar saqlanadi.
            </p>
          </>
        ) : (
          <p>
            Boshlangan urinishlarning vaqti saqlanadi. Yangi muddat testga
            kirish uchun amal qiladi.
          </p>
        ))
      )}
      <ScheduleReason reason={reason} setReason={setReason} />
      <button type="button" onClick={onBack}>
        Ortga
      </button>{" "}
      <button type="button" onClick={() => onConfirm(reason)}>
        {label}ni tasdiqlash
      </button>
    </dialog>
  );
}
