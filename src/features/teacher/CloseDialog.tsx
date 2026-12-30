import { useEffect, useRef, useState } from "react";
import { ScheduleReason } from "./ScheduleDialog";

const reasons = {
  ordinary: "Oddiy urinish",
  extra: "Qo‘shimcha vaqt",
  permission: "Maxsus ruxsat",
  legacy: "Shaxsiy muddat",
};

export type CloseMode = "entry" | "finish";
export interface CloseReview {
  title: string;
  groupName: string;
  groupId: string;
  open: boolean;
  results: string;
  ordinary: number;
  students: {
    uid: string;
    name: string;
    deadline: number;
    reason: keyof typeof reasons;
  }[];
  entry?: string;
  finish?: string;
}

export function CloseDialog({
  review,
  details,
  onCancel,
  onConfirm,
}: {
  review: CloseReview;
  details: string;
  onCancel: () => void;
  onConfirm: (mode: CloseMode, reason: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [reason, setReason] = useState("");
  const [mode, setMode] = useState<CloseMode>(review.open ? "entry" : "finish");
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  const stop = mode === "finish";
  const ending = stop ? review.ordinary : 0;
  const names = new Map<string, number>();
  for (const { name } of review.students)
    names.set(name, (names.get(name) ?? 0) + 1);
  const date = new Intl.DateTimeFormat("uz-UZ", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  return (
    <dialog
      ref={dialog}
      onCancel={onCancel}
      aria-label="Testni yopish"
      style={{ overflowWrap: "anywhere" }}
    >
      <h3>
        “{review.title}” · {details}
      </h3>
      {review.open ? (
        <fieldset>
          <legend>Yangi kirishni yopish</legend>
          <label>
            <input
              type="radio"
              name="closeMode"
              checked={!stop}
              onChange={() => setMode("entry")}
            />
            Faqat kirishni yopish
          </label>
          {review.finish && (
            <div>
              <label>
                <input
                  type="radio"
                  name="closeMode"
                  checked={stop}
                  onChange={() => setMode("finish")}
                />
                Oddiy urinishlarni ham hozir yakunlash
              </label>
            </div>
          )}
        </fieldset>
      ) : (
        <p>
          Kirish avval yopilgan. Oddiy urinishlarni hozir yakunlashingiz mumkin.
        </p>
      )}
      <p>
        {review.open && "Yangi o‘quvchilar umumiy tartibda kira olmaydi. "}
        Maxsus ruxsatlar va qo‘shimcha vaqt saqlanadi.
      </p>
      {review.open && review.results === "afterClose" && (
        <p>Kirish yopilgach, baholangan natijalar o‘quvchilarga ko‘rinadi.</p>
      )}
      <p role="status">
        Hozir yakunlanadi — {ending} ta. Davom etadi —{" "}
        {review.students.length - ending} ta.
      </p>
      {stop && (
        <p>
          <strong>
            Yakunlanadigan urinishlarga yangi javob qabul qilinmaydi.
          </strong>{" "}
          Baholashda saqlangan javoblar hisobga olinadi.
        </p>
      )}
      {!!review.students.length && (
        <ul>
          {review.students.map((s) => (
            <li key={s.uid}>
              {s.name}
              {names.get(s.name)! > 1 && " (" + s.uid + ")"} ·{" "}
              {reasons[s.reason]} —{" "}
              {stop && s.reason === "ordinary" ? (
                <strong>hozir yakunlanadi</strong>
              ) : (
                date.format(s.deadline) + " gacha davom etadi"
              )}
            </li>
          ))}
        </ul>
      )}
      <ScheduleReason reason={reason} setReason={setReason} />
      <button type="button" onClick={onCancel}>
        Ortga qaytish
      </button>{" "}
      <button
        type="button"
        disabled={!review[mode]}
        onClick={() => onConfirm(mode, reason)}
      >
        {stop
          ? review.open
            ? "Kirishni yopish va " + ending + " ta urinishni yakunlash"
            : ending + " ta urinishni yakunlash"
          : "Faqat kirishni yopishni tasdiqlash"}
      </button>
    </dialog>
  );
}
