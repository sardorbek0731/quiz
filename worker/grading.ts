import { effectiveTest } from "./releaseRounds";
import type { Env } from "./auth";
import { readAttemptId } from "./attemptId";
import type { ServiceEnv } from "./google";
import { firestore } from "./groups";
import {
  gradeAttempt,
  markGradeReview,
  type GradingDoc as Doc,
} from "./resultRelease";
import { gradingTime } from "./timing";
import { gradingKey, type GradingKey } from "./evaluation";

type WorkerEnv = Env & ServiceEnv;
type Candidate = Pick<Doc, "name" | "fields">;
const batchSize = 100;
const root = (env: WorkerEnv) =>
  `projects/${env.VITE_FIREBASE_PROJECT_ID}/databases/(default)/documents`;
const timestamp = (ms: number) => ({
  timestampValue: new Date(ms).toISOString(),
});

async function query(env: WorkerEnv, structuredQuery: unknown) {
  const response = await firestore(env, "runQuery", { structuredQuery });
  if (!response.ok) throw new Error("Baholash navbati o'qilmadi");
  const rows = (await response.json()) as { document?: Doc }[];
  return rows.flatMap((row) => (row.document ? [row.document] : []));
}

const selection = {
  fields: ["testId", "nextGradeAt", "attemptId", "startedAt", "studentId"].map(
    (fieldPath) => ({ fieldPath }),
  ),
};
function due(
  env: WorkerEnv,
  collectionId: string,
  fieldPath: string,
  limit: number,
) {
  const field = { fieldPath };
  return query(env, {
    from: [{ collectionId }],
    ...(collectionId === "attempts" && { select: selection }),
    where: {
      fieldFilter: {
        field,
        op: "LESS_THAN_OR_EQUAL",
        value: timestamp(Date.now()),
      },
    },
    orderBy: [{ field, direction: "ASCENDING" }],
    limit,
  });
}

// Jadval uzaygan yoki kalit vaqtincha yo'q bo'lsa, navbatdagi boshqa
// o'quvchilarni to'smasdan keyingi tekshiruv vaqtini belgilaymiz.
function reschedule(doc: Doc, when?: number) {
  return {
    update: {
      name: doc.name,
      fields: when === undefined ? {} : { nextGradeAt: timestamp(when) },
    },
    updateMask: { fieldPaths: ["nextGradeAt"] },
    currentDocument: { updateTime: doc.updateTime },
  };
}

// Dastlabki ro'yxat faqat nomzodlarni tanlaydi. Haqiqiy javob, muddat,
// test holati va kalit bitta tranzaksiyada qayta o'qiladi.
async function gradeBatch(
  env: WorkerEnv,
  candidates: Candidate[],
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
  if (documents.size) {
    const response = await firestore(env, "batchGet", {
      documents: [...documents],
      newTransaction: { readWrite: {} },
    });
    if (!response.ok) throw new Error("Baholash ma'lumotlari olinmadi");
    const rows = (await response.json()) as {
      transaction?: string;
      found?: Doc;
    }[];
    transaction = rows[0]?.transaction;
    if (!transaction) throw new Error("Baholash tranzaksiyasi boshlanmadi");
    for (const { found } of rows) if (found) docs.set(found.name, found);
  }

  let committed = false;
  try {
    const writes: unknown[] = [];
    const byTest = new Map<string, GradingKey | undefined>();
    const now = Date.now();
    let deferred = 0;
    for (const { name, fields } of candidates) {
      const doc = docs.get(name);
      if (!doc || readAttemptId(fields) !== readAttemptId(doc.fields)) continue;
      if (doc.fields.status?.stringValue !== "active") {
        if (doc.fields.nextGradeAt) writes.push(reschedule(doc));
        continue;
      }
      const id = doc.fields.testId?.stringValue;
      const testDoc = effectiveTest(docs.get(`${base}/tests/${id}`));
      const test = testDoc?.fields;
      if (test?.status?.stringValue === "cancelled") {
        if (doc.fields.nextGradeAt) writes.push(reschedule(doc));
        continue;
      }
      const when =
        test?.status?.stringValue === "published"
          ? gradingTime(test, doc.fields)
          : NaN;
      if (when > now) {
        if (Date.parse(doc.fields.nextGradeAt?.timestampValue ?? "") !== when)
          writes.push(reschedule(doc, when));
        continue;
      }
      if (test && id && !byTest.has(id)) {
        byTest.set(
          id,
          gradingKey(
            test,
            docs.get(`${base}/testKeys/${id}`)?.fields,
            docs.get(`${base}/testContent/${id}`)?.fields,
          ),
        );
      }
      const keys = id && byTest.get(id);
      const grade =
        Number.isFinite(when) && testDoc && keys
          ? gradeAttempt(doc, keys, testDoc)
          : undefined;
      if (grade) writes.push(grade);
      else {
        writes.push(markGradeReview(doc, now + 60_000));
        deferred++;
      }
    }
    if (progress) writes.push(progress);
    if (!writes.length) return true;
    const result = await firestore(env, "commit", { writes, transaction });
    committed = result.ok;
    if (result.status === 409) return false;
    if (!committed) throw new Error("Baholash saqlanmadi");
    if (deferred)
      console.warn(
        JSON.stringify({ event: "grading_deferred", count: deferred }),
      );
    return true;
  } finally {
    if (transaction && !committed)
      await firestore(env, "rollback", { transaction });
  }
}

// O'qituvchi oynasi ham fon vazifasi bilan bir xil yo'ldan baholaydi.
export async function gradeExpired(
  env: WorkerEnv,
  testId: string,
  attempts: Doc[],
) {
  for (
    let i = 0;
    i < Math.min(attempts.length, 3 * batchSize);
    i += batchSize
  ) {
    const batch = attempts.slice(i, i + batchSize).map(({ name, fields }) => ({
      name,
      fields: { ...fields, testId: { stringValue: testId } },
    }));
    if (!(await gradeBatch(env, batch))) break;
  }
}

// Eski faol urinishlar bir marta, qisqartirilgan jadval esa faqat
// o'sha test doirasida ko'riladi. Davom etish nuqtasi baholar bilan saqlanadi.
async function scanPage(env: WorkerEnv, job: Doc | undefined) {
  const id = job?.fields.testId?.stringValue;
  const cursor = job?.fields.cursor?.stringValue;
  const equals = (fieldPath: string, stringValue: string) => ({
    fieldFilter: { field: { fieldPath }, op: "EQUAL", value: { stringValue } },
  });
  const active = equals("status", "active");
  const rows = await query(env, {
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
  const page = rows.slice(0, batchSize);
  const more = rows.length > batchSize;
  const name = job?.name ?? `${root(env)}/gradingState/legacy`;
  const currentDocument = job
    ? { updateTime: job.updateTime }
    : { exists: false };
  const fields = more
    ? { ...job?.fields, cursor: { stringValue: page[page.length - 1].name } }
    : { done: { booleanValue: true } };
  const progress =
    id && !more
      ? { delete: name, currentDocument }
      : { update: { name, fields }, currentDocument };
  await gradeBatch(
    env,
    id ? page : page.filter((row) => !row.fields.nextGradeAt),
    progress,
  );
}

async function legacyPage(env: WorkerEnv) {
  const response = await firestore(env, "batchGet", {
    documents: [`${root(env)}/gradingState/legacy`],
  });
  if (!response.ok) throw new Error("Avvalgi urinishlar holati olinmadi");
  const [row] = (await response.json()) as { found?: Doc }[];
  if (!row.found?.fields.done?.booleanValue) await scanPage(env, row.found);
}

export async function runGrading(env: WorkerEnv) {
  // Bir chaqiruvdagi so'rovlar soni chegaralangan. Tugamagan ish navbatda qoladi.
  const errors: unknown[] = [];
  async function run(task: () => Promise<void>) {
    try {
      await task();
    } catch (error) {
      errors.push(error);
    }
  }
  await run(async () => {
    for (let i = 0; i < 3; i++) {
      const ready = await due(env, "attempts", "nextGradeAt", batchSize);
      if (!ready.length) break;
      if (!(await gradeBatch(env, ready)) || ready.length < batchSize) break;
    }
  });
  await run(async () => {
    for (const job of await due(env, "gradingScans", "dueAt", 3))
      await run(() => scanPage(env, job));
  });
  await run(() => legacyPage(env));
  if (errors.length)
    throw new AggregateError(errors, "Avtomatik baholash to'liq bajarilmadi");
}
