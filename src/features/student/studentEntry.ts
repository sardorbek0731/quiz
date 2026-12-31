import { attemptRequests, type ReadAttempt } from "./attemptRequests.ts";
import type { StartPreview } from "./startPreview";
import type { Attempt } from "./TakeTest";
import type { Result } from "../../shared/scorePolicy";

type Reply = Awaited<ReturnType<ReadAttempt>>;
type StartResult =
  | { data: Attempt | Result }
  | { error: string; uncertain?: boolean };

function validStart(data: Attempt | Result, preview: StartPreview) {
  if (
    data?.testId !== preview.testId ||
    !data.attemptId ||
    data.attemptId === preview.previousAttemptId
  )
    return false;
  if ("finished" in data)
    return (
      data.finished === true &&
      data.total > 0 &&
      (data.score === null || Number.isFinite(data.score))
    );
  return (
    Number.isFinite(data.remaining) &&
    data.remaining > 0 &&
    Array.isArray(data.questions) &&
    data.questions.length > 0 &&
    (preview.questionCount === undefined ||
      data.questions.length === preview.questionCount) &&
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

  async function confirm(
    preview: StartPreview,
    onCheck: () => void,
  ): Promise<StartResult | undefined> {
    const path = "/api/student/attempt?testId=" + preview.testId;
    const requestId = crypto.randomUUID();
    const headers = { "X-Start-Request": requestId };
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
          validStart(data, preview)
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

  return { post, confirm, cancel: requests.cancel };
}
