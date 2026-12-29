import { useEffect, useEffectEvent } from "react";
import { api } from "./api";

export type Receipt = { version: number; resultId?: string };
export type ViewKind = "result" | "analysis" | "history";

// Faqat ko‘rsatilgan ma’lumotni tasdiqlaymiz. Tarmoq ishlamasa belgi qoladi.
export function useResultView(
  testId: string,
  attemptId: string,
  kind: ViewKind,
  receipt?: Receipt,
  onViewed?: (kind: ViewKind) => void,
  dialog?: React.RefObject<HTMLDialogElement | null>,
) {
  const version = receipt?.version,
    resultId = receipt?.resultId;
  const saved = useEffectEvent(() => onViewed?.(kind));
  useEffect(() => {
    if (!version || (!resultId && kind !== "analysis")) return;
    let active = true;
    function shown() {
      if (document.hidden || (dialog && !dialog.current?.open)) return;
      document.removeEventListener("visibilitychange", shown);
      void api("/api/student/result-view?testId=" + testId, {
        method: "POST",
        headers: {
          "X-Attempt-Id": attemptId,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ kind, version, resultId }),
      })
        .then((response) => {
          if (active && response.ok) saved();
        })
        .catch(() => {
          /* Keyingi ochishda qayta uriniladi. */
        });
    }
    document.addEventListener("visibilitychange", shown);
    shown();
    return () => {
      active = false;
      document.removeEventListener("visibilitychange", shown);
    };
  }, [attemptId, testId, kind, version, resultId, dialog]);
}
