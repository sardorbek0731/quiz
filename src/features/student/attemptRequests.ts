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

export type ReadAttempt = (
  path: string,
  init: RequestInit,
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
      const cancelled = new Promise<never>((_, reject) =>
        signal.addEventListener("abort", () => reject(signal.reason), {
          once: true,
        }),
      );
      try {
        await task(async (path, init) => {
          const result = await Promise.race([
            receive(send, signal, path, init),
            cancelled,
          ]);
          signal.throwIfAborted();
          return result;
        });
      } catch (error) {
        if (!signal.aborted || signal.reason.name === "TimeoutError")
          throw error;
      } finally {
        clearTimeout(timer);
        if (active.get(key) === controller) active.delete(key);
      }
    },
    cancel() {
      for (const controller of active.values()) controller.abort();
      active.clear();
    },
  };
}
