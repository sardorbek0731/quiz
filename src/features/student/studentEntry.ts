import { attemptRequests, type ReadAttempt } from "./attemptRequests.ts";
import type { StartPreview } from "./startPreview";
import type { StudentTest } from "./StudentTests";
import type { Attempt } from "./TakeTest";
import type { Result } from "../../shared/scorePolicy";

type Reply = Awaited<ReturnType<ReadAttempt>>;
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
  ): Promise<StartResult | undefined> {
    const { id, attemptId, windowId: previous, questionCount } = test;
    if (!attemptId)
      return { error: "Test holati o‘zgardi. Testlarni yangilang." };
    const reply = await request(async (read) => {
      const open = (prior?: string) =>
        read(`/api/student/attempt?testId=${id}&resume=1`, {
          method: "POST",
          headers: {
            "X-Attempt-Id": attemptId,
            "X-Attempt-Window": windowId,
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
    if (!reply) return;
    const { response, data } = reply;
    if (
      response.ok &&
      validEntry(data, id, windowId, questionCount) &&
      data.attemptId === attemptId
    )
      return { data };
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
