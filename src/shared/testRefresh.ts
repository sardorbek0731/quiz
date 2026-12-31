// Qurilma soati noto‘g‘ri bo‘lishi mumkin. Server hisoblagan eng yaqin
// o‘zgarish vaqtida ro‘yxatni bir marta yangilaymiz.
export function nextTestRefresh(tests: { refreshInMs?: number }[]) {
  let delay = Infinity;
  for (const { refreshInMs } of tests)
    if (refreshInMs && refreshInMs > 0) delay = Math.min(delay, refreshInMs);
  return delay;
}

export function scheduleTestRefresh(
  tests: { refreshInMs?: number }[],
  refresh: () => void,
) {
  const delay = nextTestRefresh(tests);
  if (!Number.isFinite(delay)) return;

  // Brauzer taymerining chegarasi taxminan 24,8 kun.
  const end = performance.now() + delay;
  let timer: number;
  function schedule() {
    const remaining = end - performance.now();
    if (remaining <= 0) refresh();
    else
      timer = window.setTimeout(
        schedule,
        Math.min(Math.ceil(remaining), 2_147_483_647),
      );
  }
  schedule();
  return () => window.clearTimeout(timer);
}
