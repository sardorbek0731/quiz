import { useEffect, useState } from "react";
import { api } from "../../shared/api";
import { AnswerList, type Answer } from "./StudentAnswers";

interface Review {
  attemptId: string;
  answers: Answer[] | null;
  keyVersion: number | null;
  extraMinutes: number | null;
  leaves: number | null;
  permissionType?: "makeup" | "retake";
  permissionReason?: string;
  regrades: {
    version: number;
    before: number;
    after: number;
    reason?: string;
    at?: string;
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
  useEffect(() => {
    let active = true;
    api(url, { headers: { "X-Attempt-Id": attemptId } })
      .then(async (response) => {
        const result = await response.json();
        if (!active) return;
        if (!response.ok || result.attemptId !== attemptId)
          setError(result.error || "Urinish o‘zgardi. Tarixni yangilang.");
        else setData(result);
      })
      .catch(() => {
        if (active) setError("Tafsilotlarni yuklab bo‘lmadi.");
      });
    return () => {
      active = false;
    };
  }, [url, attemptId]);
  if (error) return <p role="alert">{error}</p>;
  if (!data) return <p role="status">Tafsilotlar yuklanmoqda…</p>;
  return (
    <>
      <p>
        Qo‘shimcha vaqt —{" "}
        {data.extraMinutes === null
          ? "qayd yo‘q"
          : data.extraMinutes + " daqiqa"}
        . Oynadan chiqish —{" "}
        {data.leaves === null ? "qayd yo‘q" : data.leaves + " marta"}.
      </p>
      {data.permissionType && (
        <p>
          {data.permissionType === "retake"
            ? "Qayta ishlash"
            : "Kechikib topshirish"}{" "}
          sababi — {data.permissionReason ?? "saqlanmagan"}
        </p>
      )}
      {data.regrades.length > 0 && (
        <section>
          <h5>Qayta baholash</h5>
          <ul>
            {data.regrades.map((change) => (
              <li key={change.version}>
                Kalitning {change.version}-versiyasi
                {change.at &&
                  " (" + new Date(change.at).toLocaleString() + ")"}{" "}
                — {change.before} → {change.after} ball. {change.reason}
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
