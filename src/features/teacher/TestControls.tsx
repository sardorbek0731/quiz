import { useState } from "react";
import type { testLabels } from "../../shared/testIdentity";
import { api } from "../../shared/api";
import { CloseDialog, type CloseMode, type CloseReview } from "./CloseDialog";
import { CancelDialog, type CancelReview } from "./CancelDialog";
import {
  ScheduleDialog,
  ScheduleForm,
  type ScheduleReview,
  type ScheduleWindow,
  type ScheduleChange,
} from "./ScheduleDialog";

type Command =
  | ScheduleChange
  | {
      action: "close";
      mode?: CloseMode;
      confirmation?: string;
      reason?: string;
    }
  | { action: "cancel"; reason?: string; confirmation?: string };

export function TestControls({
  testId,
  identify,
  canClose,
  canFinish,
  revision,
  window,
  previousClose,
  locked,
  onDone,
}: {
  testId: string;
  identify: ReturnType<typeof testLabels>;
  canClose: boolean;
  canFinish: boolean;
  revision: string;
  window?: ScheduleWindow;
  previousClose: string;
  locked: boolean;
  onDone: () => void;
}) {
  const [schedule, setSchedule] = useState<
    (ScheduleReview & { revision: string }) | null
  >(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [review, setReview] = useState<CloseReview | null>(null);
  const [cancellation, setCancellation] = useState<CancelReview | null>(null);

  async function send(command: Command) {
    if (busy) return;
    const preview = !("confirmation" in command);
    setBusy(true);
    setError("");
    setReview(null);
    setCancellation(null);
    setSchedule(null);
    try {
      const response = await api(`/api/teacher/test?id=${testId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...command, revision, preview }),
      });
      if (!response.ok) {
        setError((await response.json()).error);
        onDone();
      } else if (!preview) onDone();
      else if (command.action === "close") setReview(await response.json());
      else if (command.action === "cancel")
        setCancellation(await response.json());
      else setSchedule({ ...(await response.json()), revision });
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
          details={identify(testId, review)}
          onCancel={() => setReview(null)}
          onConfirm={(mode, reason) =>
            void send({
              action: "close",
              mode,
              reason,
              confirmation: review[mode],
            })
          }
        />
      )}
      {cancellation && (
        <CancelDialog
          review={cancellation}
          details={identify(testId, cancellation)}
          onBack={() => setCancellation(null)}
          onConfirm={(reason) =>
            void send({
              action: "cancel",
              reason,
              confirmation: cancellation.confirmation,
            })
          }
        />
      )}
      {schedule &&
        (schedule.revision === revision && schedule.window === window ? (
          <ScheduleDialog
            review={schedule}
            details={identify(testId, schedule)}
            onBack={() => setSchedule(null)}
            onConfirm={(reason) =>
              void send({
                action: schedule.action,
                reason,
                window: schedule.window,
                closesAt: schedule.closesAt,
                confirmation: schedule.confirmation,
              })
            }
          />
        ) : (
          <p role="alert">
            Jadval yoki test holati o‘zgardi. Amalni qayta tanlang.
          </p>
        ))}
      {locked ? (
        <p>Javoblar tahlili ochilgan. Testga kirishni qayta ochib bo‘lmaydi.</p>
      ) : (
        <>
          {(canClose || canFinish) && (
            <button disabled={busy} onClick={() => send({ action: "close" })}>
              {canClose ? "Yopish" : "Faol urinishlarni yakunlash"}
            </button>
          )}
          {window && (
            <ScheduleForm
              key={revision + window}
              window={window}
              previousClose={previousClose}
              busy={busy}
              onReview={send}
            />
          )}
        </>
      )}
      <button disabled={busy} onClick={() => send({ action: "cancel" })}>
        Bekor qilish
      </button>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
