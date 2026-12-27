import { useState } from "react";
import { api } from "../../shared/api";

export function TestControls({
  testId,
  fullTime,
  locked,
  onDone,
}: {
  testId: string;
  fullTime: boolean;
  locked: boolean;
  onDone: () => void;
}) {
  const [closesAt, setClosesAt] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function send(action: "close" | "extend" | "cancel", question: string) {
    if (action === "extend" && !closesAt)
      return setError("Yangi yopilish vaqtini tanlang");
    if (!confirm(question)) return;
    setBusy(true);
    setError("");
    try {
      const response = await api(`/api/teacher/test?id=${testId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          closesAt:
            action === "extend" ? new Date(closesAt).toISOString() : undefined,
        }),
      });
      if (response.ok) onDone();
      else setError(((await response.json()) as { error: string }).error);
    } catch {
      setError("Server bilan bog'lanib bo'lmadi");
    }
    setBusy(false);
  }

  return (
    <div>
      {locked ? (
        <p>Javoblar tahlili ochilgan. Testga kirishni qayta ochib bo‘lmaydi.</p>
      ) : (
        <>
          <button
            disabled={busy}
            onClick={() =>
              send(
                "close",
                fullTime
                  ? "Yangi kirish yopilsinmi? Boshlagan o'quvchilar davom etadi."
                  : "Test yopilsinmi? Oddiy urinishlar hozir tugaydi. Alohida berilgan vaqt va qayta ishlash ruxsati saqlanadi.",
              )
            }
          >
            Yopish
          </button>
          <input
            type="datetime-local"
            value={closesAt}
            onChange={(e) => setClosesAt(e.target.value)}
          />
          <button
            disabled={busy}
            onClick={() =>
              send(
                "extend",
                fullTime
                  ? "Kirish muddati o'zgartirilsinmi? Boshlangan urinishlar vaqti saqlanadi."
                  : "Muddat o'zgartirilsinmi? Faol urinishlar vaqti test davomiyligi doirasida yangilanadi.",
              )
            }
          >
            Muddatni o'zgartirish
          </button>
        </>
      )}
      <button
        disabled={busy}
        onClick={() => send("cancel", "Bekor qilinsinmi? Qaytarib bo'lmaydi.")}
      >
        Bekor qilish
      </button>
      {error && <p>{error}</p>}
    </div>
  );
}
