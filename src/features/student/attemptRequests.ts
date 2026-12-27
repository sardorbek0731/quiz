type Send = (path: string, init: RequestInit) => Promise<Response>;

// So‘rovning tanasi yoki avtorizatsiya kutilayotganida ham navbat bo‘shaydi.
async function receive(
  send: Send,
  signal: AbortSignal,
  path: string,
  init: RequestInit,
) {
  signal.throwIfAborted();
  const response = await send(path, { ...init, signal });
  const data = await response.json();
  signal.throwIfAborted();
  return { response, data };
}

type AnswerSave = { changeId: string; remaining: number };

// Oxirgi soniyalarda tasdiq kechiksa, ayni tanlovni bir marta takrorlaymiz.
// Birinchi yozuv hali serverda saqlanayotgan bo‘lishi mumkin.
async function saveNearDeadline(
  send: () => ReturnType<typeof receive>,
  { changeId, remaining }: AnswerSave,
) {
  const first = send();
  if (remaining <= 0 || remaining > 5000) return first;
  let timer: ReturnType<typeof setTimeout>;
  const delay = new Promise<undefined>((resolve) => {
    timer = setTimeout(resolve, Math.min(1000, remaining / 2));
  });
  const early = await Promise.race([first, delay]).finally(() =>
    clearTimeout(timer),
  );
  if (early) return early;

  const retry = send();
  const confirmed = async (request: typeof first) => {
    const result = await request;
    if (!result.response.ok || result.data?.revision !== changeId)
      throw new Error("Javob tasdiqlanmadi");
    return result;
  };
  // Bitta xato ikkinchi so‘rovning tasdig‘ini yo‘qotmasin. Ikkalasi ham
  // tasdiqlanmasa, odatdagi xato va ziddiyat tekshiruvlari ishlaydi.
  return Promise.any([confirmed(first), confirmed(retry)]).catch(() =>
    first.catch(() => retry),
  );
}

export type ReadAttempt = (
  path: string,
  init: RequestInit,
  answer?: AnswerSave,
) => ReturnType<typeof receive>;

export function attemptRequests(send: Send) {
  const active = new Map<string, AbortController>();
  let replaying = false;
  return {
    // Bitta urinishdagi yozuvlar bir hujjatni yangilaydi. Aloqa tiklanganda
    // eski navbatni ketma-ket yuboramiz, yangi tanlov esa darhol yuboriladi.
    async replay(ids: string[], save: (id: string) => Promise<void>) {
      if (replaying) return;
      replaying = true;
      try {
        for (const id of ids) {
          if (!active.has(id)) await save(id);
        }
      } finally {
        replaying = false;
      }
    },
    async run(
      key: string,
      task: (read: ReadAttempt) => Promise<void>,
      timeout = 10000,
    ) {
      // To‘liq nusxa faqat yozuvlar orasida olinadi. Yangi tanlov uni bekor qiladi.
      if (key === "sync" && active.size) return;
      active.get("sync")?.abort();
      active.get(key)?.abort();
      const controller = new AbortController();
      const { signal } = controller;
      active.set(key, controller);
      const timer = setTimeout(
        () => controller.abort(new DOMException("Timeout", "TimeoutError")),
        timeout,
      );
      try {
        await task(async (path, init, answer) => {
          const cancelled = new Promise<never>((_, reject) =>
            signal.addEventListener("abort", () => reject(signal.reason), {
              once: true,
            }),
          );
          const once = () =>
            Promise.race([receive(send, signal, path, init), cancelled]);
          const result =
            answer && init.method === "PUT"
              ? await saveNearDeadline(once, answer)
              : await once();
          signal.throwIfAborted();
          return result;
        });
      } catch (error) {
        if (!signal.aborted || signal.reason.name === "TimeoutError")
          throw error;
      } finally {
        clearTimeout(timer);
        // Tasdiq olingach hali kutilayotgan ikkinchi so‘rovni to‘xtatamiz.
        controller.abort();
        if (active.get(key) === controller) active.delete(key);
      }
    },
    cancel() {
      for (const controller of active.values()) controller.abort();
      active.clear();
    },
  };
}
