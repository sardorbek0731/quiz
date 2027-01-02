import { useEffect, useRef, useState } from "react";
import { analysisLabels, type AnalysisMode } from "../../shared/analysisMode";
import { scoreLabels, type ScorePolicy } from "../../shared/scorePolicy";
import { kindLabels, type TestKind } from "../../shared/testKind";
import { sourceLabels } from "../../shared/testIdentity";
import type { ExposureSource } from "./QuestionUsage";

export interface PublicationReview {
  revision: string;
  title: string;
  groupName: string;
  groupId: string;
  testKind: TestKind;
  questionCount: number;
  duration: number;
  opensAt: string;
  closesAt: string;
  opensNow: boolean;
  timingMode: "fixed" | "full";
  shuffleQuestions: boolean;
  shuffleOptions: boolean;
  results: string;
  scorePolicy: ScorePolicy;
  analysisMode: AnalysisMode;
  duplicates: number[][];
  similar?: number[][];
  allCorrect?: number[];
  sources: ExposureSource[];
  error?: string;
}

export function PublishDialog({
  review,
  details,
  resultLabel,
  onClose,
  onEdit,
  onPublish,
}: {
  review: PublicationReview;
  details: string;
  resultLabel: string;
  onClose: () => void;
  onEdit: () => void;
  onPublish: (copies: boolean) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  const sourceLabel = sourceLabels(review.sources);
  const extra = review.duplicates.reduce((sum, g) => sum + g.length - 1, 0);
  const needsConsent = review.testKind === "control" && extra > 0;
  const [accepted, setAccepted] = useState(false);
  const warnings =
    !!review.similar?.length ||
    review.duplicates.length > 0 ||
    review.sources.length > 0 ||
    !!review.allCorrect?.length;
  const date = new Intl.DateTimeFormat("uz-UZ", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  return (
    <dialog
      ref={ref}
      aria-label="Testni e’lon qilishni tasdiqlash"
      style={{ overflowWrap: "anywhere" }}
      onCancel={onClose}
    >
      <h3>“{review.title}” testini e’lon qilish</h3>
      {review.error && <p role="alert">{review.error}</p>}
      <p>
        <strong>{details}</strong> · {kindLabels[review.testKind]} ·{" "}
        {review.questionCount} ta savol · {review.duration} daqiqa
      </p>
      <p>
        {date.format(new Date(review.opensAt))} —{" "}
        {date.format(new Date(review.closesAt))} (
        {date.resolvedOptions().timeZone})
      </p>
      {review.opensNow && (
        <p>
          <strong>
            E’lon qilishingiz bilan o‘quvchilar testni boshlashi mumkin.
          </strong>
        </p>
      )}
      <p>
        {review.timingMode === "fixed"
          ? "Qat’iy yakunlash. Kech kirgan o‘quvchiga kamroq vaqt qolishi mumkin."
          : "To‘liq vaqt. Yopilishgacha kirgan o‘quvchi belgilangan vaqtni to‘liq oladi."}
      </p>
      <ul>
        <li>
          Savollarni aralashtirish — {review.shuffleQuestions ? "ha" : "yo‘q"}
        </li>
        <li>
          Variantlarni aralashtirish — {review.shuffleOptions ? "ha" : "yo‘q"}
        </li>
        <li>Natija ko‘rinishi — {resultLabel}</li>
        <li>Yakuniy ball — {scoreLabels[review.scorePolicy]}</li>
        <li>
          Javoblar tahlili — {analysisLabels[review.analysisMode]}
          {review.analysisMode !== "closed" &&
            ". Test tugagach alohida ochiladi."}
        </li>
      </ul>
      {!!review.allCorrect?.length && (
        <p>
          <strong>
            Barcha variantlari to‘g‘ri bo‘lgan savollar —{" "}
            {review.allCorrect.join(", ")}.
          </strong>{" "}
          E’lon qilishdan oldin kalitni tekshiring.
        </p>
      )}
      {review.duplicates.length > 0 && (
        <section>
          <strong>Test ichida takrorlangan savollar</strong>
          <p>
            {review.questionCount - extra} ta turli savol, {extra} ta qo‘shimcha
            nusxa. Har biriga alohida ball beriladi.
          </p>
          <ul>
            {review.duplicates.map((numbers) => (
              <li key={numbers[0]}>
                Savol raqamlari — {numbers.join(", ")} · {numbers.length}/
                {review.questionCount} ball
              </li>
            ))}
          </ul>
        </section>
      )}
      {!!review.similar?.length && (
        <section>
          <strong>O‘xshash savollar</strong>
          <p>Matn yoki variantlarda farq bor. Kalitlar mustaqil.</p>
          <ul>
            {review.similar.map((numbers) => (
              <li key={numbers[0]}>{numbers.join(", ")}</li>
            ))}
          </ul>
        </section>
      )}
      {needsConsent && (
        <label>
          <input
            type="checkbox"
            checked={accepted}
            onChange={(e) => setAccepted(e.target.checked)}
          />
          Nazorat testida takroriy savollarning har biriga alohida ball
          berilishini tasdiqlayman.
        </label>
      )}
      {review.sources.length > 0 && (
        <section>
          <strong>Avval tahlilda ochilgan savollar</strong>
          <p>
            O‘quvchilar savollarni yoki to‘g‘ri javoblarni ko‘rgan bo‘lishi
            mumkin. Nazorat uchun ularni almashtirish tavsiya etiladi.
          </p>
          <ul>
            {review.sources.map((s) => (
              <li key={s.testId}>
                {sourceLabel(s)} · {analysisLabels[s.mode]}. Yangi testdagi
                savol raqamlari — {s.numbers.join(", ")}.
              </li>
            ))}
          </ul>
        </section>
      )}
      <p>
        E’lon qilingach, guruh, savollar va baholash tartibini o‘zgartirib
        bo‘lmaydi.
      </p>
      <button type="button" onClick={onClose}>
        Bekor qilish
      </button>{" "}
      <button type="button" onClick={onEdit}>
        Qoralamaga qaytish
      </button>{" "}
      <button
        type="button"
        disabled={needsConsent && !accepted}
        onClick={() => onPublish(needsConsent && accepted)}
      >
        {warnings
          ? "Ogohlantirishni tushundim, e’lon qilish"
          : "Tasdiqlash va e’lon qilish"}
      </button>
    </dialog>
  );
}
