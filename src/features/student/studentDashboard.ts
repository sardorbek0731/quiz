import { nextTestRefresh } from "../../shared/testRefresh.ts";

const retryDelays = [2000, 5000, 15000, 30000, 60000];
const checkInterval = 60_000;
const idleInterval = 5 * checkInterval;

export interface StudentGroup {
  archived?: boolean;
  id: string;
  name: string;
  status: "pending" | "approved";
}

type Dashboard<T> = {
  groups: StudentGroup[];
  membershipRevision?: string;
  memberships: string;
} & ({ unchanged: true } | { tests: T[] | null; failedGroups?: string[] });

// Guruhlar va testlar bir paytdagi holatni ko‘rsatishi kerak. A’zolik
// tekshiruvi jadval bo‘yicha boshlangan to‘liq yangilashni qisqartirmaydi.
export function watchStudentDashboard<T extends { refreshInMs?: number }>(
  send: (path: string, init: RequestInit) => Promise<Response>,
  update: (
    groups: StudentGroup[],
    tests?: T[] | null,
    failedGroups?: string[],
  ) => void,
  failed: (offline?: boolean) => void,
) {
  let revision: string | undefined;
  let memberships: string | undefined;
  let active: AbortController | undefined;
  let timer: number | undefined;
  let due = Infinity;
  let wallDue = Infinity;
  let lastWake = -Infinity;
  let lastChange = -Infinity;
  let failures = 0;
  let stopped = false;

  const paused = () => stopped || document.hidden || !navigator.onLine;
  // Uyquda performance.now() to‘xtab qolishi mumkin. Qurilma soati
  // faqat qayta so‘rashga sabab bo‘ladi, testni baribir server ochadi.
  const remaining = () =>
    Math.min(due - performance.now(), wallDue - Date.now());

  function schedule(checkIn: number) {
    window.clearTimeout(timer);
    const left = remaining();
    const delay = Math.min(checkIn, left);
    if (paused() || !Number.isFinite(delay)) return;
    timer = window.setTimeout(
      () => refresh(left <= checkIn),
      delay <= 0 ? 250 : Math.min(Math.ceil(delay), 2_147_483_647),
    );
  }

  function retry(status?: number, fallback = Infinity) {
    memberships = revision = undefined;
    if (status && status < 500 && status !== 408 && status !== 429) {
      schedule(Infinity);
      return;
    }
    const delay = retryDelays[failures++] ?? fallback;
    schedule(status === 429 ? Math.max(delay, checkInterval) : delay);
  }

  function checked(data: Dashboard<T>) {
    failures = 0;
    revision = data.membershipRevision;
    memberships = data.memberships;
    const idle = performance.now() - lastChange >= idleInterval;
    schedule(
      data.groups.some((g) => g.status === "approved")
        ? idle
          ? idleInterval
          : checkInterval
        : Infinity,
    );
  }

  async function refresh(full = false) {
    if (stopped) return;
    if (full || remaining() <= 0) {
      memberships = undefined;
      due = wallDue = Infinity;
    }
    if (!navigator.onLine) {
      failed(true);
      return;
    }
    if (document.hidden) return;
    const known = memberships;
    active?.abort();
    // Yengil tekshiruv davomida ham ochilish vaqtini o‘tkazib yubormaymiz.
    schedule(Infinity);
    const controller = new AbortController();
    active = controller;
    const { signal } = controller;
    const timeout = window.setTimeout(() => {
      controller.abort();
      active = undefined;
      failed();
      retry();
    }, 15000);
    signal.addEventListener("abort", () => window.clearTimeout(timeout), {
      once: true,
    });
    try {
      // Bir paytda kelgan xabarlardan faqat oxirgisi so‘rov yuboradi.
      await Promise.resolve();
      if (signal.aborted) return;
      const started = performance.now();
      const wallStarted = Date.now();
      const response = await send(
        "/api/student/tests?confirmRelease=1&dashboard=1",
        {
          method: "POST",
          signal,
          headers: known ? { "X-Test-Memberships": known } : undefined,
        },
      );
      if (signal.aborted) return;
      if (!response.ok) {
        failed();
        retry(response.status);
        return;
      }
      const data: Dashboard<T> = await response.json();
      if (signal.aborted) return;
      if (!Array.isArray(data.groups) || typeof data.memberships !== "string")
        throw new Error();
      if ("unchanged" in data) {
        if (data.unchanged !== true || data.memberships !== known)
          throw new Error();
        checked(data);
        update(data.groups);
        return;
      }
      if (data.tests !== null && !Array.isArray(data.tests)) throw new Error();
      if (data.tests) {
        // Javob yo‘lda bo‘lgan vaqtni ikkinchi marta kutmaymiz.
        const delay = nextTestRefresh(data.tests);
        due = started + delay;
        wallDue = wallStarted + delay;
        lastChange = performance.now();
      }
      if (data.tests === null || data.failedGroups?.length) {
        // One persistent outage must not stop polling healthy groups.
        const partial =
          data.failedGroups?.length &&
          data.groups.some(
            (g) =>
              g.status === "approved" && !data.failedGroups?.includes(g.id),
          );
        retry(undefined, partial ? idleInterval : Infinity);
      } else checked(data);
      update(data.groups, data.tests, data.failedGroups);
    } catch {
      if (!signal.aborted) {
        failed();
        retry();
      }
    } finally {
      window.clearTimeout(timeout);
      if (active === controller) active = undefined;
    }
  }

  function wake() {
    if (paused()) {
      window.clearTimeout(timer);
      active?.abort();
      active = undefined;
      lastWake = -Infinity;
      if (!navigator.onLine) failed(true);
      return;
    }
    if (active || (performance.now() - lastWake < 2000 && remaining() > 0))
      return;
    lastWake = performance.now();
    void refresh();
  }
  function restored(event: PageTransitionEvent) {
    if (event.persisted) wake();
  }
  document.addEventListener("visibilitychange", wake);
  window.addEventListener("online", wake);
  window.addEventListener("offline", wake);
  window.addEventListener("pageshow", restored);
  return {
    refresh,
    // Ariza javobi va profil xabari istalgan tartibda kelishi mumkin.
    changed(next?: string) {
      if (next && next === revision) return;
      revision = next;
      void refresh();
    },
    stop() {
      stopped = true;
      active?.abort();
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("online", wake);
      window.removeEventListener("offline", wake);
      window.removeEventListener("pageshow", restored);
    },
  };
}
