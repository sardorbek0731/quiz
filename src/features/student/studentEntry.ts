import { attemptRequests, type ReadAttempt } from "./attemptRequests.ts";
import type { StartPreview } from "./startPreview";
import type { StudentTest } from "./StudentTests";
import type { Attempt } from "./TakeTest";
import type { Result } from "../../shared/scorePolicy";

type Reply = Awaited<ReturnType<ReadAttempt>>;
export interface TransferPreview {
  testId: string;
  attemptId: string;
  revision: string;
  remaining: number;
  answered: number;
}
type StartResult =
  | { data: Attempt | Result }
  | { error: string; uncertain?: boolean };

function validEntry(
  data: Attempt | Result,
  testId: string,
  windowId?: string,
  questionCount?: number,
) {
  if (data?.testId !== testId || !data.attemptId) return false;
  if ("finished" in data)
    return (
      data.finished === true &&
      data.total > 0 &&
      (data.score === null || Number.isFinite(data.score))
    );
  return (
    data.windowId === windowId &&
    Number.isFinite(data.remaining) &&
    data.remaining > 0 &&
    Array.isArray(data.questions) &&
    data.questions.length > 0 &&
    (questionCount === undefined || data.questions.length === questionCount) &&
    !!data.answers &&
    !!data.answerRevisions
  );
}

export function studentEntry(send: Parameters<typeof attemptRequests>[0]) {
  const requests = attemptRequests(send);

  async function request(
    task: (read: ReadAttempt) => Promise<Reply>,
    timeout = 10000,
  ) {
    let reply: Reply | undefined;
    const completed = await requests.run(
      "entry",
      async (read) => {
        reply = await task(read);
      },
      timeout,
    );
    if (completed) return reply;
  }

  function post(
    path: string,
    headers?: Record<string, string>,
    timeout?: number,
  ) {
    return request((read) => read(path, { method: "POST", headers }), timeout);
  }

  async function resume(
    test: StudentTest,
    windowId: string,
    transfer?: TransferPreview,
  ): Promise<
    StartResult | { transfer: TransferPreview; receivedAt: number } | undefined
  > {
    const { id, attemptId, windowId: previous, questionCount } = test;
    if (
      !attemptId ||
      (transfer && (transfer.testId !== id || transfer.attemptId !== attemptId))
    )
      return { error: "Test holati o‘zgardi. Testlarni yangilang." };
    const path = "/api/student/attempt?testId=" + id;
    const headers = { "X-Attempt-Id": attemptId, "X-Attempt-Window": windowId };
    const valid = (data: Attempt | Result) =>
      validEntry(data, id, windowId, questionCount) &&
      data.attemptId === attemptId &&
      (!transfer || "finished" in data || data.deviceSession === windowId);
    const openWindow = () =>
      request(async (read) => {
        const open = (prior?: string) =>
          read(path + "&resume=1", {
            method: "POST",
            headers: {
              ...headers,
              ...(prior && { "X-Previous-Window": prior }),
            },
          });
        const first = await open(previous);
        // Boshqa oyna ro‘yxat yuklangandan keyin ochilib, yopilgan bo‘lishi
        // mumkin. Server faqat shu qurilma uchun yangilangan ID qaytaradi.
        if (
          first.response.status === 409 &&
          first.data?.code === "WINDOW_CHANGED" &&
          first.data.currentWindow &&
          first.data.currentWindow !== previous
        )
          return open(first.data.currentWindow);
        return first;
      });
    let reply: Reply | undefined;
    if (transfer) {
      const uncertain =
        "Qaysi qurilma faol ekanini tekshirib bo‘lmadi. Vaqt davom etmoqda. Ro‘yxatdan testni qayta oching.";
      try {
        reply = await post(path + "&resume=1", {
          ...headers,
          "X-Transfer-Revision": transfer.revision,
        });
        if (!reply) return;
      } catch {
        // Server boshqaruvni o‘tkazgan, ammo javob yo‘qolgan bo‘lishi mumkin.
        reply = undefined;
      }
      if (
        !reply ||
        reply.response.status >= 500 ||
        reply.response.status === 408 ||
        (reply.response.ok && !valid(reply.data))
      ) {
        // «resume» va tasdiqni takrorlamaymiz. Faqat ayni oynani o‘qiymiz.
        const check = await post(path, headers, 5000).catch(() => null);
        if (!check?.response.ok || !valid(check.data))
          return { error: uncertain };
        return { data: check.data };
      }
    } else reply = await openWindow();
    if (!reply) return;
    const { response, data } = reply;
    if (response.ok && valid(data)) return { data };
    if (
      !transfer &&
      response.status === 409 &&
      data?.code === "CONFIRM_TRANSFER" &&
      data.testId === id &&
      data.attemptId === attemptId &&
      typeof data.revision === "string" &&
      /^[a-f0-9]{64}$/.test(data.revision) &&
      Number.isFinite(data.remaining) &&
      data.remaining > 0 &&
      Number.isInteger(data.answered) &&
      data.answered >= 0 &&
      (questionCount === undefined || data.answered <= questionCount)
    )
      return {
        receivedAt: performance.now(),
        transfer: {
          testId: id,
          attemptId,
          revision: data.revision,
          remaining: data.remaining,
          answered: data.answered,
        },
      };
    return {
      error:
        data?.error ||
        "Test oynasini tasdiqlab bo‘lmadi. Ro‘yxatdan qayta oching.",
    };
  }

  async function confirm(
    preview: StartPreview,
    onCheck: () => void,
    windowId?: string,
  ): Promise<StartResult | undefined> {
    const path = "/api/student/attempt?testId=" + preview.testId;
    const requestId = crypto.randomUUID();
    const headers = {
      "X-Start-Request": requestId,
      ...(windowId && { "X-Attempt-Window": windowId }),
    };
    // Tiklash so‘rovi boshlash huquqini yubormaydi. Birinchi so‘rov yetib
    // bormagan bo‘lsa, kechikib yangi urinish ochilmaydi.
    async function recover(read: ReadAttempt) {
      const check = () =>
        read(path + "&checkStart=1", { method: "POST", headers });
      const first = await check();
      if (first.response.status !== 412) return first;
      // Birinchi tekshiruv hali tugamagan tranzaksiyadan oldin kelishi mumkin.
      await new Promise((resolve) => setTimeout(resolve, 1000));
      return check();
    }

    for (const checking of [false, true]) {
      if (checking) onCheck();
      let reply: Reply | undefined;
      try {
        reply = checking
          ? await request(recover, 5000)
          : await post(
              path,
              { ...headers, "X-Start-Revision": preview.startRevision },
              8000,
            );
      } catch {
        continue;
      }
      if (!reply) return;
      const { response, data } = reply;
      if (response.ok) {
        if (
          response.headers.get("X-Start-Request") === requestId &&
          validEntry(data, preview.testId, windowId, preview.questionCount) &&
          data.attemptId !== preview.previousAttemptId
        )
          return { data };
        continue;
      }
      if (response.status >= 500 || response.status === 408) continue;
      if (checking && response.status === 412) break;
      return {
        error:
          response.status === 412
            ? "Test shartlari, ruxsat yoki urinish o‘zgardi. Shartlarni qayta tekshiring."
            : data?.error || "Testni ochib bo‘lmadi. Ro‘yxatni yangilang.",
      };
    }
    return {
      uncertain: true,
      error:
        "Test boshlanganini tasdiqlab bo‘lmadi. Vaqt ketayotgan bo‘lishi mumkin. Ro‘yxatni yangilang va faol urinish bo‘lsa, «Davom ettirish»ni bosing.",
    };
  }

  return { post, resume, confirm, cancel: requests.cancel };
}
