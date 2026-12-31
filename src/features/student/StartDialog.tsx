import { useLayoutEffect, useRef, useState } from "react";
import { questionCountLabel } from "../../shared/testIdentity";
import { kindLabels } from "../../shared/testKind";
import {
  previewTime,
  resultConditions,
  type StartPreview,
} from "./startPreview";
import "./StartDialog.css";

function duration(ms: number) {
  const seconds = Math.ceil(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  return [
    minutes && minutes + " daqiqa",
    seconds % 60 && (seconds % 60) + " soniya",
  ]
    .filter(Boolean)
    .join(" ");
}

const analysis = {
  closed: "Javoblar tahlili yopiq.",
  mistakes:
    "Natija e’lon qilinib, o‘qituvchi tahlilni ochgach xatolaringizni ko‘rasiz.",
  full: "Natija e’lon qilinib, o‘qituvchi tahlilni ochgach barcha javoblarni ko‘rasiz.",
};

const deadlineFormat = new Intl.DateTimeFormat("uz-UZ", {
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
  timeZoneName: "short",
});

export function StartDialog({
  preview,
  receivedAt,
  details,
  changed,
  onBack,
  onConfirm,
}: {
  preview: StartPreview;
  receivedAt: number;
  details: string;
  changed: boolean;
  onBack: (refresh: boolean) => void;
  onConfirm: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [elapsed, setElapsed] = useState(0);
  const [offline, setOffline] = useState(!navigator.onLine);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    const update = () => {
      setElapsed(performance.now() - receivedAt);
      setOffline(!navigator.onLine);
    };
    const timer = window.setInterval(update, 1000);
    document.addEventListener("visibilitychange", update);
    window.addEventListener("offline", update);
    window.addEventListener("online", update);
    return () => {
      dialog.close();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", update);
      window.removeEventListener("offline", update);
      window.removeEventListener("online", update);
    };
  }, [receivedAt]);

  const { entry, available } = previewTime(preview, elapsed);
  const fixed = preview.timingMode === "fixed";
  const until = deadlineFormat.format(
    new Date(preview.expiresAt ?? preview.closesAt),
  );
  const back = () => onBack(changed || !entry);
  function confirmStart() {
    const elapsedNow = performance.now() - receivedAt;
    if (
      changed ||
      !navigator.onLine ||
      elapsedNow >= preview.entryRemainingMs
    ) {
      setElapsed(elapsedNow);
      setOffline(!navigator.onLine);
      return;
    }
    onConfirm();
  }

  return (
    <dialog
      className="start-dialog"
      ref={ref}
      onCancel={back}
      aria-labelledby="start-title"
    >
      <div className="start-terms" tabIndex={0}>
        <h2 id="start-title">{preview.title}</h2>
        <p>{details}</p>
        <strong>
          {kindLabels[preview.testKind]} ·{" "}
          {questionCountLabel(preview.questionCount)} · {preview.duration}{" "}
          daqiqa
        </strong>
        <section>
          <h3>{fixed ? "Qat’iy yakunlash" : "To‘liq vaqt"}</h3>
          {fixed ? (
            <p>
              Test eng kechi {until} da tugaydi. Kech boshlasangiz, vaqt
              qisqarishi mumkin.
            </p>
          ) : (
            <p>
              {preview.permissionType ? "Ruxsat muddati" : "Kirish muddati"} —{" "}
              {until}. Shu muddatdan oldin boshlasangiz, to‘liq vaqt beriladi.
            </p>
          )}
          {preview.permissionType && (
            <p>
              <strong>
                {preview.permissionType === "retake"
                  ? "Qayta ishlash"
                  : "Kechikib topshirish"}
              </strong>{" "}
              uchun bir martalik ruxsat test boshlanganda ishlatiladi.
            </p>
          )}
          {preview.permissionType === "retake" && preview.previousAttemptId && (
            <p>
              Avvalgi urinish arxivga o‘tadi. O‘sha paytda hali e’lon qilinmagan
              ball yakuniy bahoga kirmaydi.
            </p>
          )}
        </section>
        <section>
          <h3>Baholash va natija</h3>
          <p>
            Faqat to‘g‘ri variantlarning barchasini tanlasangiz 1 ball olasiz.
            Xato yoki javobsiz savolga 0 ball beriladi.
          </p>
          <p>
            {resultConditions[preview.results]} {analysis[preview.analysisMode]}
          </p>
          <p>
            Yakuniy baho uchun{" "}
            {preview.scorePolicy === "best"
              ? "e’lon qilingan eng yuqori ball"
              : "e’lon qilingan natijalardan eng oxirgisi"}{" "}
            olinadi.
          </p>
        </section>
        <section>
          <h3>Test davomida</h3>
          <ul>
            {(preview.shuffleQuestions || preview.shuffleOptions) && (
              <li>
                {preview.shuffleQuestions && preview.shuffleOptions
                  ? "Savollar va variantlar"
                  : preview.shuffleQuestions
                    ? "Savollar"
                    : "Variantlar"}{" "}
                aralashtiriladi.
              </li>
            )}
            <li>
              Vaqt testni boshlaganingizdan hisoblanadi. Testdan chiqsangiz yoki
              internet uzilsa ham vaqt to‘xtamaydi.
            </li>
            <li>
              Javoblar avtomatik saqlanadi. Aloqa uzilsa, oynani yopmang va vaqt
              tugashidan oldin qayta ulaning. Faqat serverda saqlangan javoblar
              hisoblanadi.
            </li>
            <li>
              Bitta oynada ishlang. Boshqa qurilmada davom etsangiz,
              avvalgisidan javob yubora olmaysiz.
            </li>
            <li>
              Test oynasidan chiqishlar qayd etiladi va o‘qituvchiga ko‘rinadi.
            </li>
          </ul>
        </section>
      </div>
      <footer>
        {changed || !entry || offline ? (
          <p role="alert">
            {changed
              ? "Test holati o‘zgardi. Ortga qaytib, shartlarni qayta tekshiring."
              : !entry
                ? "Kirish muddati tugadi. Ortga qaytib, ro‘yxatni tekshiring."
                : "Internet uzildi. Boshlash uchun qayta ulaning."}
          </p>
        ) : !fixed && entry < available ? (
          <p>
            Boshlash uchun taxminan {duration(entry)} qoldi. Ishlash vaqti —{" "}
            <strong>{duration(available)}</strong>.
          </p>
        ) : (
          <p>
            Hozir boshlasangiz, taxminan <strong>{duration(available)}</strong>{" "}
            vaqtingiz bo‘ladi.
          </p>
        )}
        <button type="button" onClick={back}>
          Ortga
        </button>
        <button
          type="button"
          disabled={changed || !entry || offline}
          onClick={confirmStart}
        >
          Testni boshlash
        </button>
      </footer>
    </dialog>
  );
}
