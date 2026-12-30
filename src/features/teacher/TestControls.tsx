import { useState } from "react";
import { api } from "../../shared/api";
import { CloseDialog, type CloseMode, type CloseReview } from "./CloseDialog";
import { CancelDialog, type CancelReview } from "./CancelDialog";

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
  const [cancellation, setCancellation] = useState<CancelReview | null>(null);

  async function send(
    action: "close" | "extend" | "cancel",
    choice?:
      | { mode: CloseMode; confirmation?: string }
      | { reason: string; confirmation: string },
  ) {
    if (busy) return;
    if (action === "extend" && !closesAt)
      return setError("Yangi yopilish vaqtini tanlang");
    if (
      action === "extend" &&
      !confirm(
        fullTime
          ? "Kirish muddati o'zgartirilsinmi? Boshlangan urinishlar vaqti saqlanadi."
          : "Muddat o'zgartirilsinmi? Faol urinishlar vaqti test davomiyligi doirasida yangilanadi.",
      )
    )
      return;
    setBusy(true);
    setError("");
    setReview(null);
    setCancellation(null);
    try {
      const response = await api(`/api/teacher/test?id=${testId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          ...(action !== "extend" && {
            revision,
            ...(choice ?? { preview: true }),
          }),
          closesAt:
            action === "extend" ? new Date(closesAt).toISOString() : undefined,
        }),
      });
      if (response.ok && action === "close" && !choice)
        setReview(await response.json());
      else if (response.ok && action === "cancel" && !choice)
        setCancellation(await response.json());
      else if (response.ok) onDone();
      else {
        setError(((await response.json()) as { error: string }).error);
        if (
          action !== "extend" ||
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
          onConfirm={(mode) =>
            void send("close", { mode, confirmation: review[mode] })
          }
        />
      )}
      {cancellation && (
        <CancelDialog
          review={cancellation}
          onBack={() => setCancellation(null)}
          onConfirm={(reason) =>
            void send("cancel", {
              reason,
              confirmation: cancellation.confirmation,
            })
          }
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
          <button disabled={busy} onClick={() => send("extend")}>
            Muddatni o'zgartirish
          </button>
        </>
      )}
      <button disabled={busy} onClick={() => send("cancel")}>
        Bekor qilish
      </button>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
