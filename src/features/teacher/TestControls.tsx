import { useState } from "react";
import { api } from "../../shared/api";

export function TestControls({
  testId,
  onDone,
}: {
  testId: string;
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
      <button
        disabled={busy}
        onClick={() => send("close", "Test hozir yopilsinmi?")}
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
        onClick={() => send("extend", "Muddat o'zgartirilsinmi?")}
      >
        Muddatni o'zgartirish
      </button>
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
