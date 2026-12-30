import { useState } from "react";
import { api } from "../../shared/api";
import { CloseDialog, type CloseMode, type CloseReview } from "./CloseDialog";

export function TestControls({
  testId,
  canClose,
  canFinish,
  revision,
  fullTime,
  locked,
  onDone,
}: {
  testId: string;
  canClose: boolean;
  canFinish: boolean;
  revision: string;
  fullTime: boolean;
  locked: boolean;
  onDone: () => void;
}) {
  const [closesAt, setClosesAt] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [review, setReview] = useState<CloseReview | null>(null);

  async function send(
    action: "close" | "extend" | "cancel",
    question?: string,
    mode?: CloseMode,
  ) {
    if (busy) return;
    if (action === "extend" && !closesAt)
      return setError("Yangi yopilish vaqtini tanlang");
    if (question && !confirm(question)) return;
    setBusy(true);
    setError("");
    setReview(null);
    try {
      const response = await api(`/api/teacher/test?id=${testId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          ...(action === "close" && {
            revision,
            ...(mode
              ? { mode, confirmation: review?.[mode] }
              : { preview: true }),
          }),
          closesAt:
            action === "extend" ? new Date(closesAt).toISOString() : undefined,
        }),
      });
      if (response.ok && action === "close" && !mode)
        setReview(await response.json());
      else if (response.ok) onDone();
      else {
        setError(((await response.json()) as { error: string }).error);
        if (
          action === "close" ||
          response.status === 409 ||
          response.status === 404
        )
          onDone();
      }
    } catch {
      setError("Server bilan bog'lanib bo'lmadi");
      // Javob yo‘qolgan bo‘lsa ham, amal serverda bajarilgan bo‘lishi mumkin.
      onDone();
    }
    setBusy(false);
  }

  return (
    <div>
      {review && (
        <CloseDialog
          review={review}
          onCancel={() => setReview(null)}
          onConfirm={(mode) => void send("close", undefined, mode)}
        />
      )}
      {locked ? (
        <p>Javoblar tahlili ochilgan. Testga kirishni qayta ochib bo‘lmaydi.</p>
      ) : (
        <>
          {(canClose || canFinish) && (
            <button disabled={busy} onClick={() => send("close")}>
              {canClose ? "Yopish" : "Faol urinishlarni yakunlash"}
            </button>
          )}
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
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
