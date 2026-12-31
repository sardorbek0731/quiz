import { scheduleTestRefresh } from "../../shared/testRefresh.ts";

export interface StudentGroup {
  id: string;
  name: string;
  status: "pending" | "approved";
}

type Dashboard<T> = {
  groups: StudentGroup[];
  membershipRevision?: string;
  memberships: string;
} & ({ unchanged: true } | { tests: T[] | null });

// Guruhlar va testlar bir paytdagi holatni ko‘rsatishi kerak. A’zolik
// tekshiruvi jadval bo‘yicha boshlangan to‘liq yangilashni qisqartirmaydi.
export function watchStudentDashboard<T extends { refreshInMs?: number }>(
  send: (path: string, init: RequestInit) => Promise<Response>,
  update: (groups: StudentGroup[], tests?: T[] | null) => void,
  failed: () => void,
) {
  let revision: string | undefined;
  let memberships: string | undefined;
  let active: AbortController | undefined;
  let cancelTimer: (() => void) | undefined;
  let stopped = false;

  async function refresh(full = false) {
    if (stopped) return;
    if (full) memberships = undefined;
    const known = memberships;
    active?.abort();
    const controller = new AbortController();
    active = controller;
    const { signal } = controller;
    try {
      // Bir paytda kelgan xabarlardan faqat oxirgisi so‘rov yuboradi.
      await Promise.resolve();
      if (signal.aborted) return;
      const response = await send(
        "/api/student/tests?confirmRelease=1&dashboard=1",
        {
          method: "POST",
          signal,
          headers: known ? { "X-Test-Memberships": known } : undefined,
        },
      );
      if (!response.ok) throw new Error();
      const data: Dashboard<T> = await response.json();
      if (signal.aborted) return;
      if (!Array.isArray(data.groups) || typeof data.memberships !== "string")
        throw new Error();
      if ("unchanged" in data) {
        if (data.unchanged !== true || data.memberships !== known)
          throw new Error();
        revision = data.membershipRevision;
        update(data.groups);
        return;
      }
      if (data.tests !== null && !Array.isArray(data.tests)) throw new Error();
      if (data.tests) {
        cancelTimer?.();
        cancelTimer = scheduleTestRefresh(data.tests, () => refresh(true));
      }
      memberships = data.tests ? data.memberships : undefined;
      revision = data.tests ? data.membershipRevision : undefined;
      update(data.groups, data.tests);
    } catch {
      if (!signal.aborted) {
        memberships = undefined;
        revision = undefined;
        failed();
      }
    } finally {
      if (active === controller) active = undefined;
    }
  }

  function wake() {
    if (!active && !document.hidden && navigator.onLine) void refresh();
  }
  document.addEventListener("visibilitychange", wake);
  window.addEventListener("online", wake);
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
      cancelTimer?.();
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("online", wake);
    },
  };
}
