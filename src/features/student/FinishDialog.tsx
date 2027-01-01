import { useLayoutEffect, useRef } from "react";
import type { answerSummary } from "./answerSummary";
import "./StartDialog.css";

export function FinishDialog({
  title,
  details,
  summary,
  time,
  offline,
  onBack,
  onConfirm,
}: {
  title: string;
  details: string;
  summary: ReturnType<typeof answerSummary>;
  time: string;
  offline: boolean;
  onBack: (position?: number) => void;
  onConfirm: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const { total, saved, unanswered } = summary;
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog
      className="start-dialog"
      ref={ref}
      aria-labelledby="finish-title"
      onCancel={() => onBack()}
    >
      <div className="start-terms" tabIndex={0}>
        <h2 id="finish-title">Testni yakunlaysizmi?</h2>
        <p>
          {title} · {details}
        </p>
        <section>
          <p>Jami savollar — {total} ta</p>
          <p>Javob berilgan — {saved} ta</p>
          <p>Javobsiz — {unanswered.length} ta</p>
          <p>Yakunlagach, javoblarni o‘zgartirib bo‘lmaydi.</p>
          {!saved && (
            <strong role="alert">
              Birorta savolga javob bermadingiz. Hozir topshirsangiz, 0 ball
              olasiz.
            </strong>
          )}
          {!!unanswered.length && (
            <>
              {!!saved && <p>Har bir javobsiz savol uchun 0 ball beriladi.</p>}
              <p>Savolga qaytish uchun raqamini bosing.</p>
              <div role="group" aria-label="Javobsiz savollar">
                {unanswered.map((n) => (
                  <button
                    type="button"
                    key={n}
                    aria-label={n + "-savolga qaytish"}
                    onClick={() => {
                      ref.current?.close();
                      onBack(n);
                    }}
                  >
                    {n}
                  </button>
                ))}
              </div>
            </>
          )}
        </section>
      </div>
      <footer>
        <p>Qolgan vaqt — {time}</p>
        {offline && (
          <p role="alert">Internet uzildi. Topshirish uchun qayta ulaning.</p>
        )}
        <button type="button" onClick={() => onBack()}>
          Savollarga qaytish
        </button>
        <button
          type="button"
          disabled={offline || !!summary.pending}
          onClick={onConfirm}
        >
          Testni yakunlash
        </button>
      </footer>
    </dialog>
  );
}
