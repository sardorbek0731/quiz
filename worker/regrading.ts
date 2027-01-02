import { questionText } from "../src/shared/questionCopies.ts";
import type { Env } from "./auth";
import {
  attemptIdOf,
  historyAttemptId,
  isArchivedAttempt,
  isCurrentAttempt,
} from "./attemptId";
import type { ServiceEnv } from "./google";
import {
  orderedDocuments,
  firestore,
  firestoreRows,
  queryRows,
} from "./groups";
import { effectiveTest, resultReleased, testWrites } from "./releaseRounds";
import {
  evaluateAnswers,
  gradingKey,
  verifiedAnswers,
  type GradingKey,
} from "./evaluation";
import {
  attemptChange,
  currentGrade,
  hasGrade,
  list,
  versionOf,
  type GradeDoc as Doc,
  type GradeFields as Fields,
  type GradeValue as Value,
} from "./grades";

type WorkerEnv = Env & ServiceEnv;
const text = (stringValue: string) => ({ stringValue });
const integer = (n: number) => ({ integerValue: String(n) });
const timestamp = (ms = Date.now()) => ({
  timestampValue: new Date(ms).toISOString(),
});
const array = (items: string[]) => ({
  arrayValue: { values: items.map(text) },
});
const strings = (v?: Value) => list(v).map((item) => item.stringValue!);
const rootOf = (env: WorkerEnv) =>
  `projects/${env.VITE_FIREBASE_PROJECT_ID}/databases/(default)/documents`;
const nextPageSize = 100;
const stale =
  "Test, kalit yoki urinishlar o‘zgardi. Kalitni yangilab, ta’sirini qayta tekshiring.";
const emptyReport = () => ({
  total: 0,
  increased: 0,
  decreased: 0,
  unchanged: 0,
  released: 0,
  history: 0,
});
type Report = ReturnType<typeof emptyReport>;
type Job = {
  id: string;
  testId: string;
  teacherId: string;
  questionId: string;
  copies?: string[];
  before: string[];
  correct: string[];
  reason: string;
  version: number;
  testRevision: string;
  afterAll?: string;
  resultsRound: number;
  keyRevision: string;
  attemptsRevision?: string;
  phase: "previewing" | "ready" | "running" | "done" | "stale";
  collection: "attempts" | "attemptHistory";
  cursor?: string;
  progress: Report;
  digest: string;
  review?: Report;
  expectedDigest?: string;
  confirmedAt?: string;
};
type State = {
  readTime: string;
  root: string;
  test: Doc;
  key: Doc;
  content: Doc;
  changes?: Doc;
  saved?: Doc;
  job?: Job;
};

export async function loadState(
  env: WorkerEnv,
  id: string,
): Promise<State | undefined> {
  const root = rootOf(env);
  const paths = [
    "tests",
    "testKeys",
    "testContent",
    "attemptChanges",
    "regradeJobs",
  ].map((c) => root + "/" + c + "/" + id);
  const response = await firestore(env, "batchGet", { documents: paths });
  const rows = await firestoreRows<{
    found?: Doc;
    missing?: string;
    readTime?: string;
  }>(response);
  const readTime = rows[0]?.readTime;
  if (
    !readTime ||
    paths.some((p) => !rows.some((r) => (r.found?.name ?? r.missing) === p))
  )
    throw new Error("Kalit ma’lumotlari to‘liq olinmadi");
  const [test, key, content, changes, saved] = paths.map(
    (path) => rows.find((r) => r.found?.name === path)?.found,
  );
  if (!test || !key || !content) return;
  const job: Job | undefined = saved
    ? JSON.parse(saved.fields.data.stringValue!)
    : undefined;
  return {
    root,
    readTime,
    test: effectiveTest(test),
    key,
    content,
    changes,
    saved,
    job,
  };
}

export function blocked(test: Fields) {
  if (test.archive) return "Avval testni arxivdan qaytaring.";
  if (test.status?.stringValue !== "published")
    return "Bekor qilingan yoki e’lon qilinmagan test kalitini o‘zgartirib bo‘lmaydi.";
  if (!(Date.parse(test.closesAt?.timestampValue ?? "") <= Date.now()))
    return "Kalitni testga kirish yopilgach tuzatish mumkin.";
  return null;
}

export function describeJob(job: Job) {
  return {
    id: job.id,
    phase: job.phase,
    questionId: job.questionId,
    copies: job.copies,
    before: job.before,
    correct: job.correct,
    reason: job.reason,
    version: job.version,
    report: job.review,
    processed: job.progress.total,
    ...(job.phase === "ready" && { revision: job.expectedDigest }),
  };
}

export function newPreview(
  state: State,
  testId: string,
  teacherId: string,
  questionId: string,
  correct: string[],
  reason: string,
): Job {
  return {
    id: crypto.randomUUID(),
    testId,
    teacherId,
    questionId,
    copies: [],
    correct,
    reason,
    before: strings(state.key.fields.answers.mapValue?.fields?.[questionId]),
    version: versionOf(state.test.fields) + 1,
    testRevision: state.test.updateTime,
    afterAll: afterAllSchedule(state.test.fields),
    resultsRound: Number(state.test.fields.resultsRound?.integerValue ?? 0),
    keyRevision: state.key.updateTime,
    attemptsRevision: state.changes?.updateTime,
    phase: "previewing",
    collection: "attempts",
    progress: emptyReport(),
    digest: "",
  };
}

// afterAll da natijani birinchi o'qish e'lon raqamini oshiradi.
// Bunda hisoblash shartlari va ochiq natijalar soni o'zgarmaydi.
function afterAllSchedule(test: Fields) {
  if (test.results?.stringValue !== "afterAll") return;
  return JSON.stringify([
    test.opensAt,
    test.closesAt,
    test.closedThrough,
    test.timingMode,
    test.duration,
    test.status,
    test.gradeSet,
    test.keyVersion,
    ...(test.analysisOpenedAt ? [test.analysisOpenedAt] : []),
  ]);
}

function fresh(state: State, job: Job) {
  const released =
    job.afterAll !== undefined &&
    job.afterAll === afterAllSchedule(state.test.fields) &&
    Number(state.test.fields.resultsRound?.integerValue) ===
      job.resultsRound + 1;
  return (
    !blocked(state.test.fields) &&
    (job.testRevision === state.test.updateTime || released) &&
    job.keyRevision === state.key.updateTime &&
    job.attemptsRevision === state.changes?.updateTime &&
    job.teacherId === state.test.fields.teacherId.stringValue &&
    job.version === versionOf(state.key.fields) + 1
  );
}

// Har bir sahifa va uning davom etish nuqtasi bitta commitga kiradi.
// Bir vaqtda ishga tushgan Worker va brauzerdan faqat bittasi uni saqlay oladi.
async function save(
  env: WorkerEnv,
  state: State,
  job: Job,
  writes: unknown[] = [],
  transaction?: string,
) {
  const fields = {
    testId: text(job.testId),
    status: text(job.phase),
    data: text(JSON.stringify(job)),
    ...(job.phase === "running" && {
      resumeAt: timestamp(Date.now() + 60_000),
    }),
  };
  writes.push({
    update: { name: state.root + "/regradeJobs/" + job.testId, fields },
    currentDocument: state.saved
      ? { updateTime: state.saved.updateTime }
      : { exists: false },
  });
  const result = await firestore(env, "commit", { writes, transaction });
  if (!result.ok) {
    if (result.status === 409 || result.status === 400)
      return "Hisoblash holati o‘zgardi. Kalitni yangilang.";
    throw new Error("Qayta baholash saqlanmadi");
  }
  return null;
}

function audit(root: string, job: Job) {
  const report = job.review!;
  return {
    update: {
      name: root + "/auditLog/" + job.id,
      fields: {
        action: text("changeKey"),
        jobId: text(job.id),
        testId: text(job.testId),
        teacherId: text(job.teacherId),
        questionId: text(job.questionId),
        ...(job.copies?.length && { copies: array(job.copies) }),
        before: array(job.before),
        after: array(job.correct),
        reason: text(job.reason),
        previousVersion: integer(job.version - 1),
        keyVersion: integer(job.version),
        status: text(job.phase),
        at: { timestampValue: job.confirmedAt! },
        ...(job.phase !== "running" && { finishedAt: timestamp() }),
        processed: integer(job.progress.total),
        report: {
          mapValue: {
            fields: Object.fromEntries(
              Object.entries(report).map(([key, n]) => [key, integer(n)]),
            ),
          },
        },
      },
    },
  };
}

async function invalidate(
  env: WorkerEnv,
  state: State,
  job: Job,
  reason = stale,
) {
  if (job.phase === "running") {
    job.phase = "stale";
    await save(env, state, job, [audit(state.root, job)]);
  }
  return reason;
}

export async function confirm(
  env: WorkerEnv,
  state: State,
  job: Job,
  revision: unknown,
) {
  if (
    job.phase !== "ready" ||
    !job.review ||
    !job.expectedDigest ||
    job.expectedDigest !== revision ||
    !fresh(state, job)
  )
    return stale;
  // Tasdiqdan oldin boshqa oyna testni o‘zgartirgan yoki o‘quvchi
  // yangi urinish boshlagan bo‘lishi mumkin. Ikkala versiya ham
  // "running" yozilguncha shu tranzaksiya bilan himoyalanadi.
  const changes = state.root + "/attemptChanges/" + job.testId;
  const response = await firestore(env, "batchGet", {
    documents: [state.test.name, changes],
    mask: { fieldPaths: ["status"] },
    newTransaction: { readWrite: {} },
  });
  const rows = response.ok
    ? ((await response.json()) as {
        found?: Doc;
        missing?: string;
        transaction?: string;
      }[])
    : [];
  const transaction = rows[0]?.transaction;
  if (!transaction)
    return "Qayta baholashni tasdiqlab bo‘lmadi. Qayta urinib ko‘ring.";
  let committed = false;
  try {
    if (!orderedDocuments([state.test.name, changes], rows)) return stale;
    const current = rows.find((r) => r.found?.name === state.test.name)?.found;
    const change = rows.find((r) => r.found?.name === changes)?.found;
    const unchanged = state.changes
      ? change?.updateTime === state.changes.updateTime
      : rows.some((r) => r.missing === changes);
    if (current?.updateTime !== state.test.updateTime || !unchanged)
      return stale;
    job.phase = "running";
    job.collection = "attempts";
    job.cursor = undefined;
    job.progress = emptyReport();
    job.digest = "";
    job.confirmedAt = timestamp().timestampValue;
    const error = await save(
      env,
      state,
      job,
      [audit(state.root, job)],
      transaction,
    );
    committed = !error;
    return error;
  } finally {
    if (!committed) await firestore(env, "rollback", { transaction });
  }
}

async function page(env: WorkerEnv, job: Job) {
  const result = await firestore(env, "runQuery", {
    structuredQuery: {
      from: [{ collectionId: job.collection }],
      where: {
        fieldFilter: {
          field: { fieldPath: "testId" },
          op: "EQUAL",
          value: text(job.testId),
        },
      },
      orderBy: [{ field: { fieldPath: "__name__" }, direction: "ASCENDING" }],
      ...(job.cursor && {
        startAt: { values: [{ referenceValue: job.cursor }], before: false },
      }),
      limit: nextPageSize + 1,
    },
  });
  if (!result.ok) throw new Error("Urinishlar o‘qilmadi");
  const rows = await queryRows(result);
  return rows.flatMap((r) => (r.document ? [r.document] : []));
}

// Hisobotdagi sonlar teng bo'lsa ham urinishlar yoki kalit almashishini aniqlaymiz.
async function pageDigest(job: Job, docs: Doc[]) {
  const data = JSON.stringify([
    job.id,
    job.digest,
    job.collection,
    docs.map((d) => [d.name, d.updateTime]),
  ]);
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(data),
  );
  return Array.from(new Uint8Array(digest), (n) =>
    n.toString(16).padStart(2, "0"),
  ).join("");
}

function stage(
  root: string,
  job: Job,
  doc: Doc,
  current: Fields,
  after: number,
  released: boolean,
) {
  const attemptId = text(
    job.collection === "attemptHistory"
      ? historyAttemptId(doc)
      : attemptIdOf(current),
  );
  const before = Number(current.score.integerValue);
  const correction =
    before !== after && released
      ? {
          mapValue: {
            fields: {
              before: integer(before),
              after: integer(after),
              keyVersion: integer(job.version),
            },
          },
        }
      : current.correction;
  const next = {
    score: integer(after),
    keyVersion: integer(job.version),
    gradeSet: text(job.id),
    ...(correction && { correction }),
  };
  const fields = {
    score: current.score,
    attemptId,
    keyVersion: integer(job.version - 1),
    ...(current.correction && { correction: current.correction }),
    stagedGrade: { mapValue: { fields: next } },
  };
  return [
    {
      update: { name: doc.name, fields },
      updateMask: { fieldPaths: Object.keys(fields) },
      currentDocument: { updateTime: doc.updateTime },
    },
    {
      update: {
        name:
          root +
          "/gradeChanges/" +
          job.id +
          "_" +
          job.collection +
          "_" +
          doc.name.split("/").pop(),
        fields: {
          jobId: text(job.id),
          testId: text(job.testId),
          studentId: current.studentId,
          attempt: text(doc.name),
          attemptId,
          startedAt: current.startedAt,
          keyVersion: integer(job.version),
          before: current.score,
          after: integer(after),
          total: current.total,
          released: { booleanValue: released },
        },
      },
      currentDocument: { exists: false },
    },
  ];
}

// Kalit, versiya, barcha baholarning ko'rinishi va audit bir paytda almashadi.
function activate(state: State, job: Job, keys: Fields) {
  const { root, test, key } = state;
  const next = { keyVersion: integer(job.version), gradeSet: text(job.id) };
  const fields = { ...next, answers: { mapValue: { fields: keys } } };
  const archive = (version: number, values: Fields) => ({
    update: {
      name: root + "/keyVersions/" + job.testId + "_" + version,
      fields: {
        ...values,
        testId: text(job.testId),
        keyVersion: integer(version),
      },
    },
    currentDocument: { exists: false },
  });
  return [
    ...testWrites(test, next),
    {
      update: { name: key.name, fields },
      currentDocument: { updateTime: job.keyRevision },
    },
    {
      ...attemptChange(root, job.testId),
      currentDocument: job.attemptsRevision
        ? { updateTime: job.attemptsRevision }
        : { exists: false },
    },
    ...(job.version === 2 ? [archive(1, key.fields)] : []),
    archive(job.version, fields),
    audit(root, job),
  ];
}

// Use the published snapshot only. Option IDs belong to each individual
// question, so copies may need different letters for the same answer.
function linkedKeys(active: GradingKey, job: Job) {
  const source = active.get(job.questionId);
  if (!source) return;
  const label = questionText(source.text);
  const options = [...source.options.values()].map((v) => questionText(v));
  const selected = job.correct.map((id) =>
    questionText(source.options.get(id)),
  );
  const updates: Fields = { [job.questionId]: array(job.correct) };
  for (const [id, q] of active) {
    if (
      id === job.questionId ||
      questionText(q.text) !== label ||
      q.options.size !== options.length
    )
      continue;
    const byLabel = new Map(
      [...q.options].map(([key, value]) => [questionText(value), key]),
    );
    if (!options.every((v) => byLabel.has(v))) continue;
    // A legacy mixed pair requires the extra confirmation shown when
    // editing the multiple-choice copy. Never bypass it via the radio copy.
    if (source.type === "single" && q.type === "multiple")
      return "Bu savolning ko‘p javobli nusxasi bor. Tuzatishni o‘sha nusxadan boshlang va bitta javobni tasdiqlang.";
    if (
      byLabel.size !== options.length ||
      new Set(options).size !== options.length ||
      (q.type === "single" && selected.length !== 1)
    )
      return;
    updates[id] = array(selected.map((v) => byLabel.get(v)!));
  }
  return updates;
}

export async function advance(env: WorkerEnv, state: State, job: Job) {
  if (job.phase !== "previewing" && job.phase !== "running") return stale;
  if (!fresh(state, job)) return invalidate(env, state, job);
  const test = state.test.fields;
  const active = gradingKey(test, state.key.fields, state.content.fields);
  const updates = active && linkedKeys(active, job);
  if (!updates || typeof updates === "string")
    return invalidate(
      env,
      state,
      job,
      updates ??
        "Savollar yoki takroriy nusxalar kaliti mos emas. Eski baholar saqlandi.",
    );
  const copies = Object.keys(updates).filter((id) => id !== job.questionId);
  if (job.phase === "previewing" && !job.digest) job.copies = copies;
  else if (JSON.stringify(job.copies ?? []) !== JSON.stringify(copies))
    return invalidate(env, state, job);
  const keys = { ...state.key.fields.answers?.mapValue?.fields, ...updates };
  const proposed = gradingKey(
    test,
    { ...state.key.fields, answers: { mapValue: { fields: keys } } },
    state.content.fields,
  );
  if (!active || !proposed)
    return invalidate(
      env,
      state,
      job,
      "Kalit va savollar mos emas. Eski natijalar saqlandi.",
    );
  const rows = await page(env, job).catch(() => null);
  if (!rows)
    return Response.json(
      { error: "Urinishlar to‘liq olinmadi. Qayta urinib ko‘ring." },
      { status: 503 },
    );
  const docs = rows.slice(0, nextPageSize);
  const writes: unknown[] = [];
  const report = job.progress;
  const history = job.collection === "attemptHistory";
  const manual = test.results?.stringValue === "manual";
  for (const doc of docs) {
    const current = currentGrade(test, doc.fields);
    if (!hasGrade(current))
      return invalidate(
        env,
        state,
        job,
        "Hamma urinishlar yakunlanib, baholanishini kuting.",
      );
    const owned = history
      ? isArchivedAttempt(doc, state.test)
      : isCurrentAttempt(doc, state.test);
    const grade = evaluateAnswers(current, proposed);
    if (
      !owned ||
      !verifiedAnswers(test, active, current) ||
      !grade ||
      !current.startedAt?.timestampValue
    )
      return invalidate(
        env,
        state,
        job,
        "Urinish ma’lumotlari to‘liq emas. Eski natijalar saqlandi.",
      );
    const before = Number(current.score.integerValue);
    const released = history
      ? current.releasedAtArchive?.booleanValue === true
      : !manual || resultReleased(test, current);
    report.total++;
    if (history) report.history++;
    else if (released) report.released++;
    if (grade.score > before) report.increased++;
    else if (grade.score < before) report.decreased++;
    else report.unchanged++;
    if (job.phase === "running")
      writes.push(
        ...stage(state.root, job, doc, current, grade.score, released),
      );
  }
  job.digest = await pageDigest(job, docs);
  if (rows.length > nextPageSize) job.cursor = docs[docs.length - 1].name;
  else if (!history) {
    job.collection = "attemptHistory";
    job.cursor = undefined;
  } else if (job.phase === "previewing") {
    job.phase = "ready";
    job.review = { ...report };
    job.expectedDigest = job.digest;
  } else {
    if (
      job.digest !== job.expectedDigest ||
      JSON.stringify(report) !== JSON.stringify(job.review)
    )
      return invalidate(env, state, job);
    job.phase = "done";
    writes.push(...activate(state, job, keys));
  }
  return save(env, state, job, writes);
}

// Tasdiqlangan hisoblash brauzer yopilib qolsa ham davom etadi.
export async function resumeRegrading(env: WorkerEnv) {
  const response = await firestore(env, "runQuery", {
    structuredQuery: {
      from: [{ collectionId: "regradeJobs" }],
      where: {
        fieldFilter: {
          field: { fieldPath: "resumeAt" },
          op: "LESS_THAN_OR_EQUAL",
          value: timestamp(),
        },
      },
      orderBy: [{ field: { fieldPath: "resumeAt" }, direction: "ASCENDING" }],
      limit: 2,
    },
  });
  if (!response.ok) throw new Error("Qayta baholash navbati o‘qilmadi");
  const rows = await queryRows(response);
  const results = await Promise.allSettled(
    rows.map(async (row) => {
      const id = row.document?.fields.testId?.stringValue;
      if (!id) return;
      const state = await loadState(env, id);
      if (
        state?.job?.phase === "running" &&
        state.saved?.updateTime === row.document?.updateTime
      )
        await advance(env, state, state.job);
    }),
  );
  for (const result of results)
    if (result.status === "rejected") throw result.reason;
}
