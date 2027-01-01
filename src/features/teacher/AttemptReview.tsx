import { useEffect, useState } from "react";
import { api } from "../../shared/api";
import { AnswerList, type Answer } from "./StudentAnswers";

interface Review {
  attemptId: string;
  answers: Answer[] | null;
  keyVersion: number | null;
  extraMinutes: number | null;
  exits: number | null;
  leaves: number | null;
  permissionType?: "makeup" | "retake";
  permissionReason?: string;
  historyUnavailable?: boolean;
  regrades: {
    version: number;
    before: number;
    after: number;
    reason?: string;
    at?: string;
    confirmedAt?: string;
    released?: boolean;
  }[];
}

export function AttemptReview({
  url,
  attemptId,
}: {
  url: string;
  attemptId: string;
}) {
  const [data, setData] = useState<Review | null>(null);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    api(url, { headers: { "X-Attempt-Id": attemptId } })
      .then(async (response) => {
        const result = await response.json();
        if (!active) return;
        if (!response.ok || result.attemptId !== attemptId)
          setError(result.error || "Urinish o‘zgardi. Tarixni yangilang.");
        else {
          setError("");
          setData(result);
        }
      })
      .catch(() => {
        if (active) setError("Tafsilotlarni yuklab bo‘lmadi.");
      });
    return () => {
      active = false;
    };
  }, [url, attemptId, retry]);
  if (error)
    return (
      <p role="alert">
        {error}{" "}
        <button type="button" onClick={() => setRetry((n) => n + 1)}>
          Qayta urinish
        </button>
      </p>
    );
  if (!data) return <p role="status">Tafsilotlar yuklanmoqda…</p>;
  return (
    <>
      <p>
        Qo‘shimcha vaqt —{" "}
        {data.extraMinutes === null
          ? "qayd yo‘q"
          : data.extraMinutes + " daqiqa"}
        . Oyna yashirilishi —{" "}
        {data.leaves === null ? "qayd yo‘q" : data.leaves + " marta"}. «Orqaga»
        orqali chiqish —{" "}
        {data.exits == null ? "qayd yo‘q" : data.exits + " marta"}. Ekran
        qulflanganda ham oyna yashirilishi mumkin. Bu hisob bahoga ta’sir
        qilmaydi.
      </p>
      {data.permissionType && (
        <p>
          {data.permissionType === "retake"
            ? "Qayta ishlash"
            : "Kechikib topshirish"}{" "}
          sababi — {data.permissionReason ?? "saqlanmagan"}
        </p>
      )}
      {data.historyUnavailable && (
        <p role="alert">
          Urinish tarixi to‘liq olinmadi.{" "}
          <button onClick={() => setRetry((n) => n + 1)}>
            Tarixni qayta yuklash
          </button>
        </p>
      )}
      {data.regrades.length > 0 && (
        <section>
          <h5>Qayta baholash</h5>
          <ul>
            {data.regrades.map((change) => (
              <li key={change.version}>
                Kalitning {change.version}-versiyasi — {change.before} →{" "}
                {change.after} ball. {change.reason}
                {change.released === false && " E’longacha hisoblangan."}
                {change.confirmedAt &&
                  " Tasdiqlangan — " +
                    new Date(change.confirmedAt).toLocaleString()}
                {change.at &&
                  " · Tugagan — " + new Date(change.at).toLocaleString()}
              </li>
            ))}
          </ul>
        </section>
      )}
      <h5>
        Javoblar
        {data.keyVersion && " · Kalitning " + data.keyVersion + "-versiyasi"}
      </h5>
      {data.answers ? (
        <AnswerList answers={data.answers} />
      ) : (
        <p>Javoblarni tekshirish uchun ma’lumot yetarli emas.</p>
      )}
    </>
  );
}
