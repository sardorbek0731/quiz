import type { Attempt } from "./TakeTest";
import { answerStorage } from "./answerStorage.ts";

type Answers = Attempt["answers"];
type Snapshot = Pick<Attempt, "answers" | "answerRevisions">;
type Change = {
  position?: number;
  choice: string[];
  deviceSession?: string;
  baseRevision: string | null;
  changeId: string;
  sent: string[];
};

const same = (a: string[], b: string[]) =>
  a.length === b.length && a.every((value) => b.includes(value));
const validChangeId = (value: unknown) =>
  typeof value === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
    value,
  );

// Bir savolga tegishli so'rovlar tasdiqlanguncha oxirgi tanlov shu oynada qoladi.
export function pendingAnswers(attempt: Attempt, uid?: string) {
  const storage = answerStorage(attempt, uid);
  const positions = new Map(
    attempt.questions.map(({ id }, index) => [id, index + 1]),
  );
  let durable = false;
  const pending: Record<string, Change> = {};
  let saved: Answers = {};
  let revisions: Record<string, string> = {};
  try {
    const stored = storage.read();
    for (const { id, options, type } of attempt.questions) {
      const entry = stored?.[id];
      const choice: unknown = entry?.choice;
      if (
        !Array.isArray(choice) ||
        new Set(choice).size !== choice.length ||
        (type === "single" && choice.length > 1) ||
        !choice.every((value) => options.some((o) => o.id === value))
      )
        continue;
      const legacy = Array.isArray(entry.base);
      if (
        !legacy &&
        ((entry.baseRevision !== null &&
          typeof entry.baseRevision !== "string") ||
          !validChangeId(entry.changeId) ||
          !Array.isArray(entry.sent) ||
          !entry.sent.every(validChangeId))
      )
        continue;
      if (entry.deviceSession !== attempt.deviceSession || legacy) {
        // Boshqa qurilmadan qaytganda hatto bo‘sh savolga ham eski
        // tanlovni o‘quvchi tasdig‘isiz yubormaymiz.
        const base = attempt.answers[id];
        if (same(choice, base ?? [])) continue;
        const unchanged =
          legacy &&
          !attempt.deviceSession &&
          (!attempt.answerRevisions?.[id] ||
            attempt.answerRevisions[id] === "legacy");
        pending[id] = {
          choice,
          deviceSession: attempt.deviceSession,
          changeId: crypto.randomUUID(),
          sent: [],
          baseRevision:
            unchanged && same(entry.base, base ?? [])
              ? base
                ? "legacy"
                : null
              : "unknown",
        };
      } else pending[id] = entry;
    }
  } catch {
    // Xotira yopiq bo'lsa ham ochiq oynadagi javoblar yuboriladi.
  }

  function persist() {
    for (const [id, change] of Object.entries(pending))
      change.position = positions.get(id);
    durable = storage.save(pending);
  }

  function reconcile(snapshot: Snapshot, questionId?: string) {
    // Bir savoldagi ziddiyatni tekshirayotganda boshqa yozuvlar davom etadi.
    if (!questionId) {
      saved = {};
      revisions = {};
    }
    for (const id of questionId
      ? [questionId]
      : Object.keys(snapshot.answers)) {
      if (snapshot.answers[id]) {
        saved[id] = snapshot.answers[id];
        revisions[id] = snapshot.answerRevisions?.[id] ?? "legacy";
      } else {
        delete saved[id];
        delete revisions[id];
      }
    }
    for (const [id, change] of Object.entries(pending)) {
      if (questionId && id !== questionId) continue;
      const current = revisions[id] ?? null;
      if (current === change.baseRevision) continue;
      const previous = current ? change.sent.indexOf(current) : -1;
      if (previous >= 0 && current !== change.changeId) {
        // B → A → B da serverdagi birinchi B oxirgi B ni tasdiqlamaydi.
        // Oradagi A hali yo‘lda bo‘lishi mumkin.
        change.baseRevision = current;
        change.sent = change.sent.slice(previous + 1);
      } else if (same(change.choice, saved[id] ?? [])) delete pending[id];
    }
  }
  reconcile(attempt);

  const conflicted = (id: string) =>
    pending[id].baseRevision !== (revisions[id] ?? null);
  function choose(id: string, choice: string[]) {
    pending[id] = {
      choice,
      deviceSession: attempt.deviceSession,
      baseRevision: revisions[id] ?? null,
      changeId: crypto.randomUUID(),
      sent: pending[id]?.sent ?? [],
    };
    persist();
  }
  function prepare(id: string) {
    const change = pending[id];
    if (!change || conflicted(id)) return;
    if (!change.sent.includes(change.changeId)) {
      change.sent.push(change.changeId);
      change.sent = change.sent.slice(-33);
      persist();
    }
    // Faqat shu oynada aynan shu savol uchun yuborilgan oldingi tanlovlar.
    // Keyingi bosish allaqachon yuborilgan so‘rovni o‘zgartirmasligi kerak.
    const supersedes = change.sent
      .filter((id) => id !== change.changeId)
      .slice(-32);
    return {
      questionId: id,
      optionIds: change.choice,
      baseRevision: change.baseRevision,
      changeId: change.changeId,
      ...(supersedes.length && { supersedes }),
    };
  }
  return {
    persist,
    complete() {
      const numbers = Object.keys(pending).map((id) => positions.get(id)!);
      return storage.complete(numbers);
    },
    view() {
      const answers = { ...saved };
      const waiting: string[] = [];
      const conflicts: Answers = {};
      for (const [id, change] of Object.entries(pending)) {
        answers[id] = change.choice;
        if (conflicted(id)) conflicts[id] = saved[id] ?? [];
        else waiting.push(id);
      }
      return {
        answers,
        waiting,
        conflicts,
        durable,
        answerRevisions: { ...revisions },
      };
    },
    choose,
    prepare,
    confirm({
      questionId: id,
      optionIds,
      changeId,
    }: NonNullable<ReturnType<typeof prepare>>) {
      saved[id] = optionIds;
      revisions[id] = changeId;
      if (pending[id]?.changeId === changeId) delete pending[id];
      else if (pending[id]) {
        pending[id].baseRevision = changeId;
        const sent = pending[id].sent;
        pending[id].sent = sent.slice(sent.indexOf(changeId) + 1);
      }
      persist();
    },
    sync(snapshot: Snapshot, questionId?: string) {
      reconcile(snapshot, questionId);
      persist();
    },
    keepLocal(id: string) {
      const choice = pending[id].choice;
      delete pending[id];
      choose(id, choice);
    },
    useServer(id: string) {
      delete pending[id];
      persist();
    },
    clear() {
      for (const id of Object.keys(pending)) delete pending[id];
      persist();
    },
  };
}
