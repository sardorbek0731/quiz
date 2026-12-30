import { effectiveTest } from "./releaseRounds";
import type { Env } from "./auth";
import { readAttemptId } from "./attemptId";
import type { ServiceEnv } from "./google";
import { firestore, firestoreRows } from "./groups";
import {
  gradeAttempt,
  markGradeReview,
  type GradingDoc as Doc,
} from "./resultRelease";
import { gradingTime } from "./timing";
import { gradingKey, type GradingKey } from "./evaluation";

type WorkerEnv = Env & ServiceEnv;
const batchSize = 100;
const root = (env: WorkerEnv) =>
  `projects/${env.VITE_FIREBASE_PROJECT_ID}/databases/(default)/documents`;
const timestamp = (ms: number) => ({
  timestampValue: new Date(ms).toISOString(),
});

const pages = 3;
const maxTests = 20;
const maxBatches = 6;
const counters = () => ({
  graded: 0,
  deferred: 0,
  commitAttempts: 0,
  conflicts: 0,
  retries: 0,
  splits: 0,
  oldestDueMs: 0,
  invalid: 0,
  changed: 0,
});
type Stats = ReturnType<typeof counters>;

class Conflict extends Error {}
class TemporaryError extends Error {}

async function request(env: WorkerEnv, action: string, body: unknown) {
  const response = await firestore(env, action, body).catch((error) => {
    if (error instanceof TypeError)
      throw new TemporaryError("Baholashda aloqa uzildi");
    throw error;
  });
  if (response.ok) return response;
  if (
    response.status === 409 ||
    response.status === 412 ||
    (response.status === 400 &&
      (
        (await response.json().catch(() => null)) as {
          error?: { status?: string };
        } | null
      )?.error?.status === "FAILED_PRECONDITION")
  )
    throw new Conflict("Baholash vaqtida ma’lumot o‘zgardi");
  if (response.status >= 500 || response.status === 429)
    throw new TemporaryError("Baholash xizmati vaqtincha ishlamayapti");
  throw new Error("Baholash so‘rovi bajarilmadi: " + response.status);
}

// Qayta urinish butun tranzaksiyani yangidan boshlaydi. Bir chaqiruvda
// ko‘pi bilan uchta qo‘shimcha urinish, bitta ish uchun esa bittadan.
async function retry<T>(
  stats: Stats,
  run: (again: boolean) => Promise<T>,
  background = true,
) {
  for (let pass = 0; ; pass++) {
    try {
      return await run(pass > 0);
    } catch (error) {
      if (error instanceof Conflict) stats.conflicts++;
      else if (!background || !(error instanceof TemporaryError)) throw error;
      if (pass || stats.retries >= 3) throw error;
      stats.retries++;
    }
  }
}

async function query(env: WorkerEnv, structuredQuery: unknown) {
  const response = await request(env, "runQuery", { structuredQuery });
  const rows = await firestoreRows<{ document?: Doc; readTime?: string }>(
    response,
  );
  return {
    docs: rows.flatMap((row) => (row.document ? [row.document] : [])),
    readTime: rows.at(-1)?.readTime,
  };
}

const selection = {
  fields: ["testId", "nextGradeAt", "attemptId", "startedAt", "studentId"].map(
    (fieldPath) => ({ fieldPath }),
  ),
};

// Hisoblash uchun javob varaqalari olinmaydi. Chegaradan oshgandagina
// bir xil vaqtdagi indeks bo‘yicha qo‘shimcha count so‘rovi kerak.
async function due(
  env: WorkerEnv,
  collectionId: "attempts" | "gradingScans",
  limit: number,
  stats: Stats,
) {
  const fieldPath = collectionId === "attempts" ? "nextGradeAt" : "dueAt";
  const field = { fieldPath };
  const now = Date.now();
  const filter = {
    from: [{ collectionId }],
    where: {
      fieldFilter: { field, op: "LESS_THAN_OR_EQUAL", value: timestamp(now) },
    },
  };
  const { docs, readTime } = await retry(stats, () =>
    query(env, {
      ...filter,
      ...(collectionId === "attempts" && { select: selection }),
      orderBy: [{ field, direction: "ASCENDING" }],
      limit: limit + 1,
    }),
  );
  let count: number | null = docs.length;
  if (docs.length > limit) {
    count = null;
    try {
      const result = await firestore(env, "runAggregationQuery", {
        readTime,
        structuredAggregationQuery: {
          structuredQuery: filter,
          aggregations: [{ alias: "ready", count: {} }],
        },
      });
      const rows = await firestoreRows<{
        result?: { aggregateFields?: { ready?: { integerValue?: string } } };
      }>(result);
      const total = Number(
        rows[0]?.result?.aggregateFields?.ready?.integerValue,
      );
      if (Number.isSafeInteger(total) && total >= docs.length) count = total;
    } catch {
      // Statistika ishlamasa ham tayyor urinishlar baholanadi.
    }
  }
  const first = docs[0]?.fields[fieldPath]?.timestampValue;
  return {
    docs: docs.slice(0, limit),
    count,
    age: first ? now - Date.parse(first) : 0,
  };
}

// Bir xil test kaliti va matni paketga faqat bir marta kiradi.
// Ko‘p test aralashganida bitta tranzaksiyada 100 ta matnni yuklamaymiz.
function pageOf(rows: Doc[]) {
  const tests = new Set<string>();
  let size = 0;
  for (const row of rows) {
    const id = row.fields.testId?.stringValue;
    if (id) tests.add(id);
    if (tests.size > maxTests || size === batchSize) break;
    size++;
  }
  return rows.slice(0, size);
}

// Muddat uzaygan yoki urinish navbatdan chiqqan bo‘lsa, eski qayta
// urinish oralig‘i yangi muddatga o‘tmaydi.
function reschedule(doc: Doc, when?: number) {
  return {
    update: {
      name: doc.name,
      fields: when === undefined ? {} : { nextGradeAt: timestamp(when) },
    },
    updateMask: {
      fieldPaths: [
        "nextGradeAt",
        ...(doc.fields.gradeRetry ? ["gradeRetry"] : []),
      ],
    },
    currentDocument: { updateTime: doc.updateTime },
  };
}

type Batch = {
  base: string;
  docs: Map<string, Doc>;
  keys: Map<string, GradingKey | undefined>;
  now: number;
  stats: Stats;
  background: boolean;
};

// Hisoblash faqat tranzaksiyada qayta o‘qilgan hujjatlarga tayanadi.
// Noto‘g‘ri jadval yoki varaq boshqa o‘quvchilarning yozuvini to‘xtatmaydi.
function plan(doc: Doc, batch: Batch) {
  const { base, docs, keys, now, stats, background } = batch;
  const fields = doc.fields;
  const id = fields.testId?.stringValue;
  const test = docs.get(`${base}/tests/${id}`);
  if (
    fields.status?.stringValue !== "active" ||
    test?.fields?.status?.stringValue === "cancelled" ||
    test?.fields?.status?.stringValue === "archived"
  ) {
    return fields.nextGradeAt ? reschedule(doc) : undefined;
  }
  const next = Date.parse(fields.nextGradeAt?.timestampValue ?? "");
  try {
    if (id && test?.fields.status?.stringValue === "published") {
      const current = effectiveTest(test);
      const when = gradingTime(current.fields, fields);
      if (Number.isFinite(when)) {
        if (when > now)
          return next === when ? undefined : reschedule(doc, when);
        stats.oldestDueMs = Math.max(stats.oldestDueMs, now - when);
        if (!keys.has(id))
          keys.set(
            id,
            gradingKey(
              current.fields,
              docs.get(`${base}/testKeys/${id}`)?.fields,
              docs.get(`${base}/testContent/${id}`)?.fields,
            ),
          );
        const key = keys.get(id);
        const grade = key && gradeAttempt(doc, key, current);
        if (grade) return grade;
      }
    }
  } catch {
    // Bu yerda faqat o‘qilgan ma’lumot hisoblanadi. Firestore xatolari
    // bundan tashqarida qayta ishlanadi va tekshiruv belgisi yozilmaydi.
    stats.invalid++;
  }
  // Hisobot qayta ochilganda tuzatilgan varaq darhol baholanadi,
  // nosoz varaqning allaqachon belgilangan vaqti esa surilmaydi.
  if (
    fields.needsGradeReview?.booleanValue &&
    Number.isFinite(next) &&
    (!background || next > now)
  )
    return;
  return markGradeReview(doc, now);
}

async function gradeBatch(
  env: WorkerEnv,
  candidates: Doc[],
  stats: Stats,
  background: boolean,
  progress?: unknown,
) {
  const documents = new Set<string>();
  const base = root(env);
  for (const { name, fields } of candidates) {
    documents.add(name);
    const id = fields.testId?.stringValue;
    if (!id || !/^[0-9a-f-]{36}$/.test(id)) continue;
    documents.add(`${base}/tests/${id}`);
    documents.add(`${base}/testKeys/${id}`);
    documents.add(`${base}/testContent/${id}`);
  }
  let transaction: string | undefined;
  const docs = new Map<string, Doc>();

  let committed = false;
  try {
    if (documents.size) {
      const response = await request(env, "batchGet", {
        documents: [...documents],
        newTransaction: { readWrite: {} },
      });
      const rows = (await response.json()) as {
        transaction?: string;
        found?: Doc;
        missing?: string;
        error?: unknown;
      }[];
      transaction = rows[0]?.transaction;
      if (!transaction)
        throw new TemporaryError("Baholash tranzaksiyasi boshlanmadi");
      for (const { found, missing, error } of rows) {
        if (error)
          throw new TemporaryError("Baholash ma’lumotlari to‘liq olinmadi");
        if (found) docs.set(found.name, found);
        if (found || missing) documents.delete(found?.name ?? missing!);
      }
      if (documents.size)
        throw new TemporaryError("Baholash hujjatlari yetishmayapti");
    }

    const writes: unknown[] = [];
    const batch: Batch = {
      base,
      docs,
      keys: new Map(),
      now: Date.now(),
      stats,
      background,
    };
    let graded = 0,
      deferred = 0;
    for (const { name, fields, updateTime } of candidates) {
      const doc = docs.get(name);
      if (doc?.updateTime !== updateTime) stats.changed++;
      if (!doc?.fields || readAttemptId(fields) !== readAttemptId(doc.fields))
        continue;
      const write = plan(doc, batch);
      if (!write) continue;
      if ("score" in write.update.fields) graded++;
      if ("needsGradeReview" in write.update.fields) deferred++;
      writes.push(write);
    }
    if (progress) writes.push(progress);
    if (!writes.length) return;
    stats.commitAttempts++;
    const result = await request(env, "commit", { writes, transaction });
    committed = true;
    stats.graded += graded;
    stats.deferred += deferred;
    if (progress) {
      const saved = (await result.json()) as {
        writeResults?: { updateTime?: string }[];
      };
      return saved.writeResults?.at(-1)?.updateTime;
    }
  } finally {
    if (transaction && !committed)
      await firestore(env, "rollback", { transaction }).catch(() => {});
  }
}

// Bir xil hujjat qayta-qayta o‘zgarsa, paketni bir marta bo‘lamiz.
// Cheksiz bo‘linish ham, bir urinish uchun yangi urinishni baholash ham yo‘q.
async function gradePages(
  env: WorkerEnv,
  rows: Doc[],
  stats: Stats,
  background: boolean,
) {
  const errors: unknown[] = [];
  let batches = 0;
  while (rows.length && batches++ < maxBatches) {
    const page = pageOf(rows);
    rows = rows.slice(page.length);
    try {
      await retry(
        stats,
        () => gradeBatch(env, page, stats, background),
        background,
      );
    } catch (error) {
      if (!(error instanceof Conflict)) throw error;
      if (page.length < 2 || stats.splits >= 1) {
        errors.push(error);
        continue;
      }
      stats.splits++;
      const mid = Math.ceil(page.length / 2);
      for (const part of [page.slice(0, mid), page.slice(mid)]) {
        try {
          await gradeBatch(env, part, stats, background);
        } catch (partError) {
          if (partError instanceof Conflict) stats.conflicts++;
          errors.push(partError);
        }
      }
    }
  }
  if (errors.length) throw new AggregateError(errors, "Baholashda ziddiyat");
}

// O‘qituvchi oynasi ham fon vazifasi bilan bir xil yo‘ldan baholaydi.
export async function gradeExpired(
  env: WorkerEnv,
  testId: string,
  attempts: Doc[],
) {
  const stats = counters();
  const selected = attempts.slice(0, pages * batchSize).map((doc) => ({
    ...doc,
    fields: { ...doc.fields, testId: { stringValue: testId } },
  }));
  let interrupted = false;
  try {
    await gradePages(env, selected, stats, false);
  } catch {
    interrupted = true;
    console.warn("Natijalar oynasida avtomatik baholash kechiktirildi.");
  }
  // Bir paketdagi xato oldingi yozuvlarni bekor qilmaydi. Hatto commit
  // tasdig‘i kelmasa ham, baho saqlangan bo‘lishi mumkin.
  return {
    refresh: stats.commitAttempts > 0 || stats.changed > 0,
    interrupted,
  };
}

// Eski faol urinishlar bir marta, qisqartirilgan jadval esa faqat
// o'sha test doirasida ko'riladi. Davom etish nuqtasi baholar bilan saqlanadi.
async function scanPage(env: WorkerEnv, job: Doc | undefined, stats: Stats) {
  const id = job?.fields.testId?.stringValue;
  const cursor = job?.fields.cursor?.stringValue;
  const equals = (fieldPath: string, stringValue: string) => ({
    fieldFilter: { field: { fieldPath }, op: "EQUAL", value: { stringValue } },
  });
  const active = equals("status", "active");
  const { docs: rows } = await query(env, {
    from: [{ collectionId: "attempts" }],
    select: selection,
    where: id
      ? {
          compositeFilter: {
            op: "AND",
            filters: [active, equals("testId", id)],
          },
        }
      : active,
    orderBy: [{ field: { fieldPath: "__name__" }, direction: "ASCENDING" }],
    ...(cursor && {
      startAt: { values: [{ referenceValue: cursor }], before: false },
    }),
    limit: batchSize + 1,
  });
  const page = pageOf(rows);
  const more = rows.length > page.length;
  const name = job?.name ?? `${root(env)}/gradingState/legacy`;
  const currentDocument = job
    ? { updateTime: job.updateTime }
    : { exists: false };
  const fields: Doc["fields"] = more
    ? { ...job?.fields, cursor: { stringValue: page[page.length - 1].name } }
    : { done: { booleanValue: true } };
  const progress =
    id && !more
      ? { delete: name, currentDocument }
      : { update: { name, fields }, currentDocument };
  const updated = await gradeBatch(
    env,
    id ? page : page.filter((row) => !row.fields.nextGradeAt),
    stats,
    true,
    progress,
  );
  if (job && id && more && updated)
    return { name, fields, updateTime: updated };
}

async function readJob(env: WorkerEnv, name: string) {
  const response = await request(env, "batchGet", { documents: [name] });
  const [row] = await firestoreRows<{ found?: Doc; missing?: string }>(
    response,
  );
  if (row?.found?.name === name) return row.found;
  if (row?.missing !== name)
    throw new TemporaryError("Baholash navbati to‘liq o‘qilmadi");
}

async function legacyPage(env: WorkerEnv, stats: Stats) {
  const job = await readJob(env, `${root(env)}/gradingState/legacy`);
  if (!job?.fields.done?.booleanValue) await scanPage(env, job, stats);
}

// Bir worker ichida ayni cron chaqiruvi takrorlansa natijani bo‘lishadi.
// Mustaqil workerlardagi yozuvlarni baribir Firestore tranzaksiyasi himoya qiladi.
const running = new WeakMap<WorkerEnv, { at: number; task: Promise<void> }>();
export function runGrading(env: WorkerEnv, at = Date.now()) {
  const current = running.get(env);
  if (current?.at === at) return current.task;
  const task = drainQueue(env).finally(() => {
    if (running.get(env)?.task === task) running.delete(env);
  });
  running.set(env, { at, task });
  return task;
}

async function drainQueue(env: WorkerEnv) {
  const stats = counters();
  const errors: unknown[] = [];
  let ready: number | null = null,
    oldestReadyMs = 0;
  let scans: number | null = null,
    oldestScanMs = 0;
  async function run(task: () => Promise<unknown>) {
    try {
      await task();
    } catch (error) {
      errors.push(error);
    }
  }
  await run(async () => {
    const queue = await due(env, "attempts", pages * batchSize, stats);
    ready = queue.count;
    oldestReadyMs = queue.age;
    await gradePages(env, queue.docs, stats, true);
  });
  await run(async () => {
    const queue = await due(env, "gradingScans", pages, stats);
    scans = queue.count;
    oldestScanMs = queue.age;
    // Avval har bir testdan bir sahifa, qolgan joyni yana navbat bilan.
    for (let i = 0; i < pages && queue.docs.length; i++) {
      const job = queue.docs.shift()!;
      await run(async () => {
        const next = await retry(stats, async (again) => {
          // Tasdiq yo‘qolgan yoki boshqa worker sahifani tugatgan bo‘lsa,
          // eski kursor bilan qayta yozishga urinmaymiz.
          if (
            again &&
            (await readJob(env, job.name))?.updateTime !== job.updateTime
          )
            return;
          return scanPage(env, job, stats);
        });
        if (next) queue.docs.push(next);
      });
    }
  });
  await run(() => retry(stats, () => legacyPage(env, stats)));
  if (
    ready !== 0 ||
    scans !== 0 ||
    stats.graded ||
    stats.deferred ||
    errors.length
  )
    console.info(
      JSON.stringify({
        event: "grading_queue",
        ready,
        oldestReadyMs,
        scans,
        oldestScanMs,
        ...stats,
        failures: errors.length,
      }),
    );
  if (errors.length)
    throw new AggregateError(errors, "Avtomatik baholash to'liq bajarilmadi");
}
