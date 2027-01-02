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
type ActiveRequest = { controller: AbortController; retry?: () => void };

// Oxirgi soniyalarda tasdiq kechiksa, ayni tanlov uchun zaxira so‘rov yuboramiz.
// Birinchi yozuv hali serverda saqlanayotgan bo‘lishi mumkin.
async function saveNearDeadline(
  send: () => ReturnType<typeof receive>,
  { changeId, remaining }: AnswerSave,
  active: ActiveRequest,
) {
  const deadline = performance.now() + remaining;
  const first = send();
  if (remaining <= 0 || remaining > 5000) return first;
  // A successful status alone does not confirm this choice. Use the
  // existing retry window for incomplete replies and request timeouts.
  const temporary = ({ response, data }: Awaited<typeof first>) =>
    response.status >= 500 ||
    response.status === 408 ||
    (response.ok && data?.revision !== changeId);
  let timer: ReturnType<typeof setTimeout>;
  const delay = new Promise<undefined>((resolve) => {
    timer = setTimeout(resolve, Math.min(1000, remaining / 2));
    active.controller.signal.addEventListener(
      "abort",
      () => resolve(undefined),
      {
        once: true,
      },
    );
  });
  // Tez kelgan vaqtinchalik xato ham zaxira yuborish imkonini saqlaydi.
  // Yangi tanlov yoki bekor qilish esa kutishni darhol to‘xtatadi.
  const early = await Promise.race([
    first.then(
      (reply) => (temporary(reply) ? delay : reply),
      () => delay,
    ),
    delay,
  ]).finally(() => clearTimeout(timer));
  if (early) return early;
  if (performance.now() >= deadline || active.controller.signal.aborted)
    return first;

  const retry = send();
  const confirmed = async (request: typeof first) => {
    const result = await request;
    if (!result.response.ok || result.data?.revision !== changeId)
      throw new Error("Javob tasdiqlanmadi");
    return result;
  };
  // Bitta xato ikkinchi so‘rovning tasdig‘ini yo‘qotmasin. Ikkalasi ham
  // tasdiqlanmasa, odatdagi xato va ziddiyat tekshiruvlari ishlaydi.
  const attempts = [confirmed(first), confirmed(retry)];
  let denied: Awaited<typeof first> | undefined;
  const pair = Promise.any(attempts).catch(
    () => denied ?? first.catch(() => retry),
  );
  // Oxirgi takrorlash paytida ikkala so‘rov ham band bo‘lsa, vaqtinchalik
  // xato kelishi bilan bo‘shagan o‘rindan muddatgacha bir marta foydalanamiz.
  const replay = new Promise<undefined>((resolve) => {
    let firstFailed = false;
    let lastTick = false;
    active.retry = () => {
      const left = deadline - performance.now();
      if (left <= 0) return;
      if (firstFailed) resolve(undefined);
      else if (left <= 1000) lastTick = true;
    };
    for (const request of [first, retry]) {
      const failed = () => {
        if (request === first) firstFailed = true;
        if (lastTick && performance.now() < deadline) resolve(undefined);
      };
      request.then((reply) => {
        if (temporary(reply)) failed();
        else if (reply.response.status >= 400) denied ??= reply;
      }, failed);
    }
  });
  const result = await Promise.race([pair, replay]).finally(() => {
    delete active.retry;
  });
  if (result) return result;
  if (denied) return denied;
  if (performance.now() >= deadline) return pair;
  const next = send();
  // Vaqtinchalik xato server aniqlagan ziddiyatni yashirmasin.
  return Promise.any([...attempts, confirmed(next)]).catch(
    () => denied ?? next.catch(() => pair),
  );
}

export type ReadAttempt = (
  path: string,
  init: RequestInit,
  answer?: AnswerSave,
) => ReturnType<typeof receive>;

export function attemptRequests(send: Send) {
  const active = new Map<string, ActiveRequest>();
  let backlog: { ids: string[]; running: number } | undefined;
  return {
    // Bitta hujjatga odatda ketma-ket yozamiz. Oxirgi soniyalarda bir
    // savolning kechikishi boshqalarini to‘xtatmasligi uchun ikkita joy bor.
    async replay(
      ids: string[],
      save: (id: string) => Promise<unknown>,
      urgent = false,
    ) {
      for (const id of ids) active.get(id)?.retry?.();
      const queue = (backlog ??= { ids: [], running: 0 });
      const slots = (urgent ? 2 : 1) - queue.running;
      if (slots <= 0) return;
      // Aloqa yana uzilgan bo‘lsa, oldingi ro‘yxat eskirgan bo‘lishi mumkin.
      queue.ids = ids.filter((id) => !active.has(id));
      async function drain() {
        queue.running++;
        try {
          while (backlog === queue && queue.ids.length) {
            const id = queue.ids.shift()!;
            if (!active.has(id)) await save(id);
          }
        } finally {
          if (--queue.running === 0 && backlog === queue) backlog = undefined;
        }
      }
      await Promise.all(Array.from({ length: slots }, drain));
    },
    async run(
      key: string,
      task: (read: ReadAttempt) => Promise<void>,
      timeout = 10000,
    ) {
      // To‘liq nusxa faqat yozuvlar orasida olinadi. Yangi tanlov uni bekor qiladi.
      if (key === "sync" && active.size) return false;
      active.get("sync")?.controller.abort();
      active.get(key)?.controller.abort();
      const controller = new AbortController();
      const { signal } = controller;
      const current = { controller };
      active.set(key, current);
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
              ? await saveNearDeadline(once, answer, current)
              : await once();
          signal.throwIfAborted();
          return result;
        });
        return !signal.aborted;
      } catch (error) {
        if (!signal.aborted || signal.reason.name === "TimeoutError")
          throw error;
        return false;
      } finally {
        clearTimeout(timer);
        // Tasdiq olingach hali kutilayotgan ikkinchi so‘rovni to‘xtatamiz.
        controller.abort();
        if (active.get(key) === current) active.delete(key);
      }
    },
    cancel() {
      backlog = undefined;
      for (const { controller } of active.values()) controller.abort();
      active.clear();
    },
  };
}
