// Vaqtni ko‘rsatish internetga bog‘liq emas. Qayta ulanishda avval
// tasdiqlanmagan javoblar, yozuvlar tugagach bitta sinxronlash ishlaydi.
export function watchAttempt({
  remaining,
  display,
  replay,
  sync,
}: {
  remaining: () => number;
  display: (ms: number) => void;
  replay: (urgent: boolean) => void;
  sync: () => Promise<boolean>;
}) {
  let lastSync = performance.now();
  let lastReplay = -Infinity;
  let syncing = false;
  let due = false;
  let expired = false;

  function update(wake = false) {
    const now = performance.now();
    const left = Math.max(0, remaining());
    display(left);
    if (!expired && left === 0) due = true;
    expired = left === 0;
    if (!navigator.onLine) {
      due = true;
      return;
    }

    const urgent = left <= 5000;
    if (wake || now - lastReplay >= (urgent ? 1000 : 5000)) {
      lastReplay = now;
      replay(urgent);
    }
    if (syncing) return;
    if (!wake && !due && now - lastSync < (left < 60000 ? 5000 : 30000)) return;
    syncing = true;
    due = false;
    void sync().then((completed) => {
      // Yozuv sababli o‘tkazib yuborilgan so‘rov to‘liq davrni kutmaydi.
      if (!completed) due = true;
      if (completed) lastSync = performance.now();
      syncing = false;
    });
  }

  const online = () => update(true);
  const visible = () => {
    if (!document.hidden) update(true);
  };
  const initial = setTimeout(update, 0);
  const timer = setInterval(update, 500);
  window.addEventListener("online", online);
  document.addEventListener("visibilitychange", visible);
  return () => {
    clearTimeout(initial);
    clearInterval(timer);
    window.removeEventListener("online", online);
    document.removeEventListener("visibilitychange", visible);
  };
}
