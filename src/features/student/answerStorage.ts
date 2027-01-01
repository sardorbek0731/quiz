type Identity = { testId: string; attemptId: string };
const prefix = "quiz:pending:v2:";
const noticePrefix = "quiz:unconfirmed:";
const retention = 7 * 86400000;

function remove(name: "localStorage" | "sessionStorage", key: string) {
  try {
    globalThis[name].removeItem(key);
  } catch {
    // Brauzer xotiraga kirishni cheklashi mumkin.
  }
}

export function pruneAnswers() {
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i);
      if (!key?.startsWith(prefix) && !key?.startsWith(noticePrefix)) continue;
      const raw = localStorage.getItem(key);
      if (raw && !fresh(raw)) remove("localStorage", key);
    }
  } catch {
    // Xotira yopiq bo‘lsa ham testni ochish mumkin.
  }
}

function fresh(raw: string) {
  try {
    const { savedAt, changes } = JSON.parse(raw);
    if (
      Number.isFinite(savedAt) &&
      savedAt > Date.now() - retention &&
      changes &&
      typeof changes === "object"
    )
      return changes;
  } catch {
    // Buzilgan nusxa javob sifatida yuborilmaydi.
  }
}

export function answerStorage({ testId, attemptId }: Identity, uid?: string) {
  const legacy = `quiz:pending:${testId}:${attemptId}`;
  const key = uid ? prefix + JSON.stringify([uid, testId, attemptId]) : legacy;
  const notice = noticePrefix + JSON.stringify([uid, testId, attemptId]);

  function read() {
    if (uid) {
      try {
        const raw = localStorage.getItem(key);
        if (raw) return fresh(raw) ?? {};
      } catch {
        // Shu oynadagi zaxira nusxani tekshiramiz.
      }
    }
    try {
      const raw = sessionStorage.getItem(key) ?? sessionStorage.getItem(legacy);
      return raw ? (JSON.parse(raw) ?? {}) : {};
    } catch {
      return {};
    }
  }

  function clear() {
    if (uid) remove("localStorage", key);
    remove("sessionStorage", key);
    if (uid) remove("sessionStorage", legacy);
  }

  function save(changes: object) {
    if (!Object.keys(changes).length) {
      clear();
      return true;
    }
    if (uid) {
      try {
        localStorage.setItem(
          key,
          JSON.stringify({ savedAt: Date.now(), changes }),
        );
        remove("sessionStorage", key);
        remove("sessionStorage", legacy);
        return true;
      } catch {
        // Eski tanlov yangi tanlov o‘rniga tiklanmasin.
        remove("localStorage", key);
      }
    }
    try {
      sessionStorage.setItem(key, JSON.stringify(changes));
      if (uid) remove("sessionStorage", legacy);
    } catch {
      remove("sessionStorage", key);
      remove("sessionStorage", legacy);
    }
    return false;
  }
  // Natija ochilgach tanlovlarni o‘chiramiz. Ogohlantirish uchun faqat
  // savol raqamlari kerak, ularni qayta yuborish navbatiga qo‘shmaymiz.
  function complete(numbers?: number[]) {
    const entries = Object.values(read()) as { position?: number }[];
    const positions = numbers ?? entries.map((entry) => entry?.position);
    const valid = positions.filter(
      (n): n is number =>
        typeof n === "number" && Number.isSafeInteger(n) && n > 0,
    );
    const message =
      positions.length && valid.length === positions.length
        ? { unconfirmed: valid.sort((a, b) => a - b) }
        : positions.length
          ? { pendingAtClose: true }
          : {};
    try {
      if (positions.length)
        localStorage.setItem(
          notice,
          JSON.stringify({ savedAt: Date.now(), changes: message }),
        );
      else {
        const previous = fresh(localStorage.getItem(notice) ?? "");
        if (previous?.pendingAtClose === true) return { pendingAtClose: true };
        if (
          Array.isArray(previous?.unconfirmed) &&
          previous.unconfirmed.every(Number.isSafeInteger)
        )
          return { unconfirmed: previous.unconfirmed as number[] };
      }
    } catch {
      // Xotira yopiq bo‘lsa ham hozirgi natijada ogohlantiramiz.
    } finally {
      clear();
    }
    return message;
  }
  return { read, save, clear, complete };
}
