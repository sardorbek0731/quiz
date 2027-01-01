import { api } from "../../shared/api";

type Leave = {
  testId: string;
  attemptId: string;
  windowId: string;
  sequence: number;
  kind: "hidden" | "exit";
};

export function leaveTracker(uid: string) {
  const key = "quiz:leaves:" + uid;
  // Har bir oynaning oxirgi xabari oldingi hodisalarni ham qamrab oladi.
  const pending = new Map<string, Leave>();
  const sending = new Set<string>();
  let watching = false;
  let timer: number | undefined;
  let delay = 1000;
  function persist() {
    try {
      if (pending.size)
        sessionStorage.setItem(key, JSON.stringify([...pending.values()]));
      else sessionStorage.removeItem(key);
    } catch {
      /* Xotiradagi navbat ishlashda davom etadi. */
    }
  }
  async function send(event: Leave) {
    const { windowId, testId, attemptId, kind, sequence } = event;
    if (!watching || !navigator.onLine || sending.has(windowId)) return;
    sending.add(windowId);
    let done = false;
    try {
      const res = await api(
        "/api/student/leave?testId=" + encodeURIComponent(testId),
        {
          method: "POST",
          keepalive: true,
          signal: AbortSignal.timeout(8000),
          headers: {
            "X-Attempt-Id": attemptId,
            "X-Attempt-Window": windowId,
            "X-Leave-Kind": kind,
            "X-Leave-Sequence": String(sequence),
          },
        },
      );
      const data = await res.json().catch(() => null);
      done =
        (res.ok && data?.ok === true) ||
        [400, 403, 404, 410].includes(res.status) ||
        ["DEVICE_CHANGED", "WINDOW_CHANGED", "STALE_ATTEMPT"].includes(
          data?.code,
        );
    } catch {
      /* Javob yo‘qolsa ayni raqam bilan takrorlanadi. */
    }
    sending.delete(windowId);
    const current = pending.get(windowId);
    if (current !== event) {
      if (current) void send(current);
    } else if (done) {
      pending.delete(windowId);
      persist();
      if (!pending.size) delay = 1000;
    } else if (watching && timer === undefined) {
      timer = window.setTimeout(flush, delay);
      delay = Math.min(30000, delay * 2);
    }
  }
  function flush() {
    window.clearTimeout(timer);
    timer = undefined;
    pending.forEach((event) => void send(event));
  }
  return {
    watch() {
      watching = true;
      try {
        const saved = JSON.parse(sessionStorage.getItem(key) ?? "[]");
        for (const e of saved) {
          if (
            typeof e?.windowId === "string" &&
            typeof e.testId === "string" &&
            typeof e.attemptId === "string" &&
            Number.isSafeInteger(e.sequence) &&
            (e.kind === "hidden" || e.kind === "exit") &&
            !pending.has(e.windowId)
          )
            pending.set(e.windowId, e);
        }
      } catch {
        /* Buzilgan saqlov testni to‘xtatmasin. */
      }
      flush();
      window.addEventListener("online", flush);
      window.addEventListener("pageshow", flush);
      return () => {
        watching = false;
        window.clearTimeout(timer);
        timer = undefined;
        window.removeEventListener("online", flush);
        window.removeEventListener("pageshow", flush);
      };
    },
    record(event: Leave) {
      pending.set(event.windowId, event);
      persist();
      void send(event);
    },
  };
}
