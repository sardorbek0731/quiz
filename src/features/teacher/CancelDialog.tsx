import { useEffect, useRef, useState } from "react";

export interface CancelReview {
  title: string;
  groupId: string;
  groupName?: string;
  active: number;
  expired: number;
  ungraded: number;
  permissions: number;
  released: number;
  hidden: number;
  analysisOpened: boolean;
  regrading: boolean;
  confirmation: string;
}

export function CancelDialog({
  review,
  onBack,
  onConfirm,
}: {
  review: CancelReview;
  onBack: () => void;
  onConfirm: (reason: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [reason, setReason] = useState("");
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  return (
    <dialog ref={dialog} aria-label="Testni bekor qilish" onCancel={onBack}>
      <h3>“{review.title}” testini bekor qilish</h3>
      <p>
        Guruh — {review.groupName ?? "Nomi topilmadi"} (ID{" "}
        {review.groupId.slice(0, 8)})
      </p>
      <ul>
        <li>Darhol to‘xtaydigan faol urinishlar — {review.active}</li>
        <li>
          Vaqti tugagan, baholanmay qoladigan urinishlar — {review.expired}
        </li>
        {review.ungraded > 0 && (
          <li>Bahosi aniqlanmagan urinishlar — {review.ungraded}</li>
        )}
        <li>Kuchini yo‘qotadigan ruxsatlar — {review.permissions}</li>
        <li>
          Joriy baholardan {review.released} tasi e’lon qilingan,{" "}
          {review.hidden} tasi e’lon qilinmagan.
        </li>
      </ul>
      <p>
        Qo‘shimcha vaqt va maxsus ruxsat bilan boshlangan urinishlar ham
        to‘xtaydi. Tugallanmagan urinishlarga ball berilmaydi.
      </p>
      <p>
        O‘quvchilar test, avvalgi natijalar va tahlilni ocholmaydi. Baholar va
        tarix o‘qituvchi hisobotida saqlanadi. Yangi natija e’lon qilinmaydi.
      </p>
      {review.analysisOpened && (
        <p>
          O‘quvchilar ko‘rgan javoblarni qaytarib olib bo‘lmaydi. Bu savollarga
          tegishli cheklovlar saqlanadi.
        </p>
      )}
      {review.regrading && (
        <p>Qayta baholash to‘xtaydi. Amaldagi kalit va baholar saqlanadi.</p>
      )}
      <p>
        <strong>Testni qayta ochib bo‘lmaydi.</strong>
      </p>
      <label>
        Bekor qilish sababi (faqat o‘qituvchiga ko‘rinadi)
        <textarea
          required
          maxLength={500}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </label>
      <div>
        <button type="button" onClick={onBack}>
          Ortga
        </button>{" "}
        <button
          type="button"
          disabled={!reason.trim()}
          onClick={() => onConfirm(reason.trim())}
        >
          Testni bekor qilishni tasdiqlash
        </button>
      </div>
    </dialog>
  );
}
