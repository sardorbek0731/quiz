import { questionText } from "../src/shared/questionCopies.ts";
import { coverage, searchFields, searchPage } from "./bankSearch";
import {
  bankKeys,
  bankCopyReview,
  optionId,
  type ExpectedQuestion,
} from "./bankCopies";
import { keyPolicy, multipleHint } from "../src/shared/keyPolicy.ts";
import { gradingQuestion } from "./evaluation";
import { hasVisibleText } from "../src/shared/identity.ts";
import type { ServiceEnv } from "./google";
import {
  firestore,
  firestoreRows,
  queryRows,
  orderedDocuments,
  writeConflict,
  type DocumentRow,
} from "./groups";
import type { Env } from "./auth";
import { isId } from "./draft";
import {
  bankHistory,
  digest,
  questionPrint,
  usageTests,
  usagePath,
  questionsOf,
  savedQuestions,
  readUsageDocs,
} from "./questionUsage";
import { findTests, hasLookup, questionLookupKeys } from "./questionLookup";
import { pageKey, signPage, readPage } from "./pageToken";
import { list, type GradeDoc, type GradeValue } from "./grades";
import { testWrites } from "./releaseRounds";

const fail = (error: string, status = 400) =>
  Response.json({ error }, { status });
const text = (value: string) => ({ stringValue: value });

export function questionContentError(
  question: string,
  options: string[],
  topic?: string,
) {
  // Already published snapshots are reviewed by text and answers alone.
  if (topic !== undefined && (!hasVisibleText(topic) || topic.length > 60))
    return "Mavzuni kiriting (60 belgigacha)";
  if (!hasVisibleText(question) || question.length > 1000)
    return "Savol matnini kiriting (1000 belgigacha)";
  const invalid = "2 tadan 6 tagacha to'ldirilgan variant kerak";
  if (options.length < 2 || options.length > 6) return invalid;
  const seen = new Map<string, number>();
  for (const [i, option] of options.entries()) {
    const label = questionText(option);
    if (!hasVisibleText(label) || option.length > 300) return invalid;
    const first = seen.get(label);
    if (first !== undefined)
      return `${first + 1}- va ${i + 1}-variantlar bir xil. Turli javoblar kiriting.`;
    seen.set(label, i);
  }
}

// Eski savolni tahrirlash mumkin. Bank, qoralama va yangi nashr
// uning yaroqliligini bir xil tekshiradi. Tarixiy baholash mustaqil.
export function checkBankQuestion(
  fields: GradeDoc["fields"],
  correct?: GradeValue,
) {
  const checked = gradingQuestion(fields, correct);
  if (!checked)
    return {
      issue: correct
        ? "Savol turi, variantlari yoki javob kaliti yaroqsiz."
        : "Javob kaliti topilmadi.",
    };
  const policy = keyPolicy(
    checked.type,
    checked.correct.length,
    checked.options.size,
  );
  if (policy === "one") return { issue: multipleHint };
  const issue = questionContentError(
    checked.text,
    [...checked.options.values()],
    fields.topic?.stringValue ?? "",
  );
  if (issue) return { issue };
  return { checked, allCorrect: policy === "all" };
}

const conflict = () =>
  fail(
    "Savol yoki javob kaliti o'zgargan. Ro'yxatdan yangilangan savolni tekshiring.",
    409,
  );

// A create always targets the same pair, including after deletion (the
// question tombstone remains). Keep this mapping stable across releases.
async function creationId(teacherId: string, requestId: string) {
  const hex = await digest(["question", teacherId, requestId]);
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    "8" + hex.slice(13, 16),
    "a" + hex.slice(17, 20),
    hex.slice(20, 32),
  ].join("-");
}

async function writeTarget(
  request: Request,
  env: Env & ServiceEnv,
  teacherId: string,
) {
  const creating = request.method === "POST";
  const requestId = request.headers.get("X-Question-Request") ?? "";
  if (
    creating &&
    !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(requestId)
  )
    return fail("Saqlash so‘rovi aniqlanmadi. Sahifani yangilang.");
  const id = creating
    ? await creationId(teacherId, requestId)
    : (new URL(request.url).searchParams.get("id") ?? "");
  if (!isId(id)) return fail("Savol topilmadi", 404);
  const root = `projects/${env.VITE_FIREBASE_PROJECT_ID}/databases/(default)/documents`;
  const questionPath = `${root}/questions/${id}`;
  const keyPath = `${root}/answerKeys/${id}`;
  return { id, questionPath, keyPath };
}

const deletionUnknown = () =>
  fail("O‘chirish tasdiqlanmadi. Bankni yangilab tekshiring.", 503);

async function deletionTarget(
  request: Request,
  env: Env & ServiceEnv,
  teacherId: string,
) {
  const target = await writeTarget(request, env, teacherId);
  if (target instanceof Response) return target;
  const documents = [target.questionPath, target.keyPath];
  const rows = await firestore(env, "batchGet", {
    documents,
    mask: { fieldPaths: ["teacherId", "removedBy", "bankRevision"] },
  })
    .then(firestoreRows<DocumentRow>)
    .catch(() => []);
  const pair = orderedDocuments(documents, rows);
  if (!pair) return deletionUnknown();
  const question = pair[0].found,
    key = pair[1].found;
  if (!question) return key ? deletionUnknown() : fail("Savol topilmadi", 404);
  const validTime = (value: string) =>
    typeof value === "string" &&
    /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/.test(value) &&
    Number.isFinite(Date.parse(value));
  if (!validTime(question.updateTime) || (key && !validTime(key.updateTime)))
    return deletionUnknown();
  const owner = question.fields?.teacherId?.stringValue;
  const removed = question.fields?.removedBy?.stringValue;
  const keyOwner = key?.fields?.teacherId?.stringValue;
  if (
    (owner && owner !== teacherId) ||
    (removed && removed !== teacherId) ||
    (keyOwner && keyOwner !== teacherId)
  )
    return fail("Savol topilmadi", 404);
  if (removed) {
    if (question.fields.teacherId || key) return deletionUnknown();
    return Response.json({ ok: true, id: target.id, resumed: true });
  }
  if (!owner || question.fields.removedBy || (key && !keyOwner))
    return deletionUnknown();
  if (
    request.headers.get("X-Question-Revision") !==
    questionVersion(question, key)
  )
    return conflict();
  return {
    ...target,
    question: { updateTime: question.updateTime },
    key: key ? { updateTime: key.updateTime } : { exists: false },
  };
}

// Read only. A missing row or a foreign tombstone cannot confirm deletion.
export async function checkQuestionDeletion(
  request: Request,
  env: Env & ServiceEnv,
  teacherId: string,
) {
  const state = await deletionTarget(request, env, teacherId);
  if (state instanceof Response) return state;
  return Response.json({
    ok: false,
    id: state.id,
    error: "Savol hali bankda. O‘chirishni qayta sinab ko‘ring.",
  });
}

async function writeError(response: Response, message: string) {
  if (await writeConflict(response)) return conflict();
  return fail(message, 500);
}

export async function deleteQuestion(
  request: Request,
  env: Env & ServiceEnv,
  teacherId: string,
) {
  const target = await deletionTarget(request, env, teacherId);
  if (target instanceof Response) return target;
  const response = await firestore(env, "commit", {
    writes: [
      // Matn va variantlarni o‘chiramiz. Faqat egasi qoladi, shunda hali
      // saqlanmagan tanlovni begona yoki uydirma ID dan ajrata olamiz.
      // teacherId yo‘qligi uchun bu yozuv bank so‘rovlariga kirmaydi.
      {
        update: {
          name: target.questionPath,
          fields: { removedBy: text(teacherId) },
        },
        currentDocument: target.question,
      },
      { delete: target.keyPath, currentDocument: target.key },
    ],
  }).catch(() => null);
  if (response?.ok) return Response.json({ ok: true, id: target.id });
  const state = await deletionTarget(request, env, teacherId);
  return state instanceof Response ? state : deletionUnknown();
}

function compareQuestion(
  actual: ReturnType<typeof questionDetails>,
  expected: ExpectedQuestion,
) {
  const { topic, text: question, type, options, correct: answers } = expected;
  const sameQuestion =
    actual.topic === topic &&
    actual.text === question &&
    actual.type === type &&
    actual.options.length === options.length &&
    actual.options.every(
      (o, i) => o.id === optionId(i) && o.text === options[i],
    );
  const sameKey =
    actual.version !== null &&
    actual.correct.length === answers.length &&
    answers.every((id) => actual.correct.includes(id));

  return { sameQuestion, sameKey };
}

async function confirmCreation(
  env: Env & ServiceEnv,
  teacherId: string,
  target: { id: string; questionPath: string; keyPath: string },
  expected: ExpectedQuestion,
  pair?: DocumentRow[],
) {
  if (!pair) {
    const documents = [target.questionPath, target.keyPath];
    const rows = await firestore(env, "batchGet", { documents })
      .then(firestoreRows<DocumentRow>)
      .catch(() => []);
    pair = orderedDocuments(documents, rows);
  }
  const question = pair?.[0].found;
  const key = pair?.[1].found;
  if (question?.fields?.removedBy?.stringValue === teacherId)
    return fail("Avval saqlangan savol o‘chirilgan. Qayta yaratilmadi.", 409);
  if (
    !question ||
    !key ||
    question.fields?.teacherId?.stringValue !== teacherId ||
    key.fields?.teacherId?.stringValue !== teacherId
  )
    return fail("Saqlash tasdiqlanmadi. Shu savolni qayta yuboring.", 503);
  const { sameQuestion, sameKey } = compareQuestion(
    questionDetails(question, key),
    expected,
  );
  if (!sameQuestion || !sameKey)
    return fail(
      "Bu so‘rovdagi savol yoki kalit hozir boshqacha. Bankni tekshiring. Hech narsa o‘zgartirilmadi.",
      409,
    );
  return Response.json({ id: target.id, resumed: true });
}

export async function createQuestion(
  request: Request,
  env: Env & ServiceEnv,
  teacherId: string,
) {
  const body = (await request.json().catch(() => null)) as Record<
    string,
    unknown
  > | null;

  const topic = (typeof body?.topic === "string" ? body.topic : "").trim();
  const question = (typeof body?.text === "string" ? body.text : "").trim();
  const type = body?.type;
  const options = Array.isArray(body?.options)
    ? body.options.map((option) =>
        typeof option === "string" ? option.trim() : "",
      )
    : [];
  const correct = Array.isArray(body?.correct) ? body.correct : [];

  const invalid = questionContentError(question, options, topic);
  if (invalid) return fail(invalid);
  if (type !== "single" && type !== "multiple")
    return fail("Savol turi noto'g'ri");
  if (
    !correct.length ||
    correct.length !== new Set(correct).size ||
    correct.some((i) => !Number.isInteger(i) || i < 0 || i >= options.length)
  ) {
    return fail("To'g'ri javobni belgilang");
  }
  const policy = keyPolicy(type, correct.length, options.length);
  if (policy === "invalid") return fail("Bitta to'g'ri javob belgilang");
  if (policy === "one") return fail(multipleHint);
  if (policy === "all" && body?.confirmAll !== true)
    return fail("Barcha variantlar to‘g‘riligini tasdiqlang.");

  const target = await writeTarget(request, env, teacherId);
  if (target instanceof Response) return target;
  const answers = correct.map(optionId);
  const keys = await bankKeys(teacherId, question, options);

  const writes = [
    {
      update: {
        name: target.questionPath,
        fields: {
          teacherId: text(teacherId),
          ...keys,
          ...searchFields(teacherId, topic, question, type),
          topic: text(topic),
          text: text(question),
          type: text(type),
          options: {
            arrayValue: {
              values: options.map((option, i) => ({
                mapValue: {
                  fields: { id: text(optionId(i)), text: text(option) },
                },
              })),
            },
          },
        },
      },
    },
    {
      update: {
        name: target.keyPath,
        fields: {
          teacherId: text(teacherId),
          correct: {
            arrayValue: { values: answers.map(text) },
          },
        },
      },
    },
  ];
  const expected = { topic, text: question, type, options, correct: answers };
  const creating = request.method === "POST";
  const revision = creating ? null : request.headers.get("X-Question-Revision");
  if (!creating && !revision) return conflict();
  const documents = [target.questionPath, target.keyPath];
  const unavailable = () =>
    fail("Saqlash tasdiqlanmadi. Qayta tekshiring.", 503);
  let transaction: string | undefined;
  try {
    const rows = await firestoreRows<DocumentRow>(
      await firestore(env, "batchGet", {
        documents,
        newTransaction: { readWrite: {} },
      }),
    );
    transaction = rows[0]?.transaction;
    const pair = orderedDocuments(documents, rows);
    if (!pair || !transaction) return unavailable();
    const current = pair[0].found;
    const key = pair[1].found;
    // Resolve retries before considering other copies. A confirmed request
    // always maps to the original ID, even if more copies were added later.
    if (creating && (current || key))
      return confirmCreation(env, teacherId, target, expected, pair);
    let changes = writes;
    if (!creating) {
      if (!current || current.fields?.removedBy?.stringValue)
        return fail("Savol topilmadi yoki o‘chirilgan.", 404);
      if (
        !current.fields?.teacherId?.stringValue ||
        (key && !key.fields?.teacherId?.stringValue) ||
        !Number.isFinite(Date.parse(current.updateTime)) ||
        (key && !Number.isFinite(Date.parse(key.updateTime)))
      )
        return unavailable();
      if (
        current.fields.teacherId.stringValue !== teacherId ||
        (key && key.fields.teacherId.stringValue !== teacherId)
      )
        return fail("Savol topilmadi", 404);

      const actual = questionDetails(current, key);
      const { sameQuestion, sameKey } = compareQuestion(actual, expected);
      if (sameQuestion && sameKey)
        return Response.json({ id: target.id, resumed: true });
      if (actual.revision !== revision) return conflict();
      if (request.headers.get("X-Check-Only") === "1")
        return fail(
          "Tahrir hali tasdiqlanmadi. Qayta saqlashingiz mumkin.",
          503,
        );
      changes = writes.filter((_, i) => (i === 0 ? !sameQuestion : !sameKey));
    }
    // Sahifadan tashqaridagi eski nusxani ko‘rmay qolmaslik uchun.
    if (!(await coverage(env, teacherId, { transaction })))
      return Response.json(
        {
          code: "BANK_INDEX",
          error:
            "Avval bankda qidiruv indeksini tayyorlang, so‘ng qayta saqlang. Kiritilgan matn shu oynada turibdi.",
        },
        { status: 409 },
      );
    const warning = await bankCopyReview(
      env,
      teacherId,
      transaction,
      target.id,
      expected,
      keys,
      revision,
      body?.copyHint,
      body?.copyConsent,
    );
    if (warning) return warning;
    const response = await firestore(env, "commit", {
      transaction,
      writes: creating
        ? changes.map((write) => ({
            ...write,
            currentDocument: { exists: false },
          }))
        : changes,
    }).catch(() => null);
    if (!response?.ok && creating)
      return confirmCreation(env, teacherId, target, expected);
    if (!response) return unavailable();
    if (!response.ok) return writeError(response, "Savol saqlanmadi");
    transaction = undefined;
    return Response.json({ id: target.id }, { status: creating ? 201 : 200 });
  } catch {
    return unavailable();
  } finally {
    if (transaction)
      await firestore(env, "rollback", { transaction }).catch(() => null);
  }
}

// Savol va kalit alohida hujjatlar. Ikkalasining ham versiyasi muhim.
export function questionVersion(
  question: { updateTime: string; fields?: GradeDoc["fields"] },
  key?: { updateTime: string },
) {
  return `${question.fields?.bankRevision?.stringValue ?? question.updateTime}|${key?.updateTime ?? "missing"}`;
}

export function questionDetails(
  question: Pick<GradeDoc, "fields" | "updateTime">,
  key?: Pick<GradeDoc, "fields" | "updateTime">,
) {
  const { fields } = question;
  const revision = questionVersion(question, key);
  return {
    issue: checkBankQuestion(fields, key?.fields.correct).issue,
    revision,
    version: key ? revision : null,
    topic: fields.topic?.stringValue ?? "",
    text: fields.text?.stringValue ?? "",
    type: fields.type?.stringValue ?? "",
    options: list(fields.options).map((v) => ({
      id: v.mapValue?.fields?.id?.stringValue ?? "",
      text: v.mapValue?.fields?.text?.stringValue ?? "",
    })),
    correct: list(key?.fields.correct).map((v) => v.stringValue),
  };
}

type Database = Env & ServiceEnv;
const bankKey = (env: Database, teacher: string) =>
  pageKey(env, "question-history", [teacher]);

async function bankTime(env: Database, teacher: string) {
  const name = `projects/${env.VITE_FIREBASE_PROJECT_ID}/databases/(default)/documents/${usagePath(teacher)}`;
  const rows = await firestoreRows<{ readTime?: string }>(
    await firestore(env, "batchGet", {
      documents: [name],
      mask: { fieldPaths: ["revision"] },
    }),
  );
  const readTime = rows[0]?.readTime;
  if (!readTime || !Number.isFinite(Date.parse(readTime)))
    throw new Error("Tarix vaqti olinmadi.");
  return { readTime };
}

export async function listQuestions(
  env: Database,
  teacherId: string,
  summary = false,
  saved: string | null = null,
  request?: Request,
) {
  if (saved !== null && (!summary || !isId(saved)))
    return fail("Savol ID sini tekshiring.");
  const now = summary ? await bankTime(env, teacherId) : undefined;
  const page =
    request && now && !saved
      ? await searchPage(request, env, teacherId, now)
      : undefined;
  if (page instanceof Response) return page;
  const scope = page?.scope ?? now;
  async function query(collectionId: string) {
    const response = await firestore(env, "runQuery", {
      ...scope,
      structuredQuery: {
        from: [{ collectionId }],
        where: {
          fieldFilter: {
            field: { fieldPath: "teacherId" },
            op: "EQUAL",
            value: text(teacherId),
          },
        },
      },
    });
    const rows = await queryRows(response);
    return rows.flatMap(({ document }) =>
      document
        ? [
            {
              id: document.name.split("/").pop()!,
              fields: document.fields,
              updateTime: document.updateTime,
            },
          ]
        : [],
    );
  }

  async function selected(id: string) {
    const root = `projects/${env.VITE_FIREBASE_PROJECT_ID}/databases/(default)/documents`;
    const documents = [root + "/questions/" + id, root + "/answerKeys/" + id];
    const rows = await firestoreRows<DocumentRow>(
      await firestore(env, "batchGet", { ...scope, documents }),
    );
    const pair = orderedDocuments(documents, rows);
    if (!pair) throw Error("Savol to‘liq olinmadi.");
    return pair.map(({ found }) =>
      found?.fields.teacherId?.stringValue === teacherId
        ? [{ id, fields: found.fields, updateTime: found.updateTime }]
        : [],
    );
  }
  const [questions, keys] = page
    ? [page.questions, page.keys]
    : saved
      ? await selected(saved)
      : await Promise.all([query("questions"), query("answerKeys")]);
  if (saved && (!questions.length || !keys.length))
    return fail("Savol yoki kalit topilmadi.", 404);
  const keysById = new Map(keys.map((key) => [key.id, key]));
  const identities = await Promise.all(
    questions.map(async ({ id, fields, updateTime }) => {
      const key = keysById.get(id);
      return {
        id,
        version: key ? questionVersion({ updateTime, fields }, key) : null,
        print: await questionPrint(fields),
      };
    }),
  );
  // Katta bank uchun bir xil testlarni ko‘p marta o‘qimaymiz.
  const search = summary
    ? {
        brief: true,
        questions: page || identities.length <= 15 ? identities : undefined,
      }
    : {};
  const tests =
    page && !questions.length
      ? { items: [], incomplete: false, needsIndex: false }
      : await usageTests(env, teacherId, "history", scope, search).catch(
          (error) => {
            if (!summary) throw error;
            return { items: [], incomplete: true, needsIndex: false };
          },
        );
  const history = bankHistory(tests.items);
  const items = questions.map((question, i) => {
    const { id } = question;
    return {
      id,
      ...questionDetails(question, keysById.get(id)),
      usage: summary
        ? { ...history.summary(identities[i]), incomplete: tests.incomplete }
        : history.full(identities[i]),
    };
  });
  if (!scope) return Response.json(items);
  return Response.json(
    {
      questions: page ? items.slice(0, page.ids.length) : items,
      ...(page && { ...page.meta, pinned: items.slice(page.ids.length) }),
      needsIndex: tests.needsIndex,
      incomplete: tests.incomplete,
      snapshot: await signPage(await bankKey(env, teacherId), scope),
    },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}

export async function questionHistory(
  request: Request,
  env: Database,
  teacherId: string,
) {
  const params = new URL(request.url).searchParams;
  const id = params.get("history") ?? "";
  const after = params.get("after") ?? undefined;
  if (!isId(id) || (after !== undefined && !isId(after)))
    return fail("Savol yoki sahifa topilmadi.", 404);
  const stale = () =>
    fail("Savollar banki o‘zgargan yoki eskirgan. Sahifani yangilang.", 412);
  const root = `projects/${env.VITE_FIREBASE_PROJECT_ID}/databases/(default)/documents/`;
  const q = root + "questions/" + id,
    k = root + "answerKeys/" + id;
  try {
    const rows = await firestoreRows<DocumentRow>(
      await firestore(env, "batchGet", {
        documents: [q, k],
        mask: { fieldPaths: ["teacherId", "text", "options", "bankRevision"] },
      }),
    );
    const pair = orderedDocuments([q, k], rows);
    const now = Date.parse(rows[0]?.readTime ?? "");
    if (!pair || !Number.isFinite(now))
      throw Error("Tarix so‘rovi to‘liq emas.");
    const question = pair[0].found;
    const key = pair[1].found;
    if (
      question?.fields.teacherId?.stringValue !== teacherId ||
      (key && key.fields.teacherId?.stringValue !== teacherId)
    )
      return fail("Savol topilmadi.", 404);
    const revision = questionVersion(question, key);
    if (request.headers.get("X-Question-Revision") !== revision) return stale();
    const scope = await readPage<{ readTime: string }>(
      await bankKey(env, teacherId),
      now,
      request.headers.get("X-Usage-Snapshot"),
    );
    if (!scope) return stale();
    const identity = {
      id,
      version: key ? revision : null,
      print: await questionPrint(question.fields),
    };
    const size = 10;
    const tests = await usageTests(env, teacherId, "history", scope, {
      questions: [identity],
      page: { after, limit: size + 1 },
    });
    const items = tests.items.map(({ index, ...test }) => ({
      ...test,
      relation: index.match(identity),
    }));
    return Response.json(
      {
        items: items.slice(0, size),
        next: items.length > size ? items[size - 1].testId : null,
        incomplete: tests.incomplete,
      },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch {
    return fail("Savol tarixini yuklab bo‘lmadi. Qayta urinib ko‘ring.", 503);
  }
}

// Faqat o‘qituvchi boshlagan tayyorlashda yozamiz. Shu orada o‘zgargan
// hujjatga eski nusxaning indeksini qo‘llamaymiz.
export async function prepareQuestionIndex(
  request: Request,
  env: Database,
  teacherId: string,
) {
  const after = new URL(request.url).searchParams.get("after") ?? undefined;
  if (after !== undefined && !isId(after)) return fail("Sahifa noto‘g‘ri.");
  const size = 20;
  let transaction: string | undefined;
  let committed = false;
  try {
    const scope = await bankTime(env, teacherId);
    const { docs } = await findTests(
      env,
      teacherId,
      scope,
      [
        "teacherId",
        "status",
        "questionIds",
        "questionPrints",
        "questionLookupKeys",
        "scheduleBoundary",
      ],
      { maintenance: { after, limit: size + 1 } },
    );
    const batch = docs.slice(0, size).filter((d) => !hasLookup(d.fields));
    // Eski chegarani mustahkamlash uchun e’lon davri ham kerak bo‘lishi
    // mumkin. Yangi jadvalning kuchga kirishi esa updateTime dan aniq.
    const legacyBoundary = (doc: GradeDoc) =>
      doc.fields.scheduleBoundary &&
      !doc.fields.scheduleBoundary.mapValue?.fields?.validBefore;
    const published = batch.filter(
      (d) => d.fields.status?.stringValue !== "draft" && !legacyBoundary(d),
    );
    const pathOf = (d: GradeDoc) => "testContent/" + d.name.split("/").pop();
    const content = await readUsageDocs(
      env,
      published.map(pathOf),
      ["questions"],
      scope,
      10,
    );
    // Qayta baholash test versiyasiga bog‘liq. Ish boshlanmaganini commit
    // tugaguncha tekshiramiz, shu jumladan hali vazifa yaratilmagan bo‘lsa ham.
    const safe = new Set<string>();
    if (published.length) {
      const jobs = published.map((doc) =>
        doc.name.replace("/documents/tests/", "/documents/regradeJobs/"),
      );
      const rows = await firestoreRows<{
        transaction?: string;
        found?: GradeDoc;
        missing?: string;
      }>(
        await firestore(env, "batchGet", {
          documents: jobs,
          mask: { fieldPaths: ["status"] },
          newTransaction: { readWrite: {} },
        }),
      );
      transaction = rows[0]?.transaction;
      if (!transaction) throw new Error("Indeksni tayyorlash boshlanmadi.");
      for (const [i, path] of jobs.entries()) {
        const row = rows.find(
          (r) => r.found?.name === path || r.missing === path,
        );
        const status = row?.found?.fields?.status?.stringValue;
        if (row?.missing === path || status === "done" || status === "stale")
          safe.add(published[i].name);
      }
    }
    const writes = [];
    for (const doc of batch) {
      if (legacyBoundary(doc)) continue;
      const ids = questionsOf(doc.fields);
      const draft = doc.fields.status?.stringValue === "draft";
      if (!draft && !safe.has(doc.name)) continue;
      const questions = draft
        ? ids.map(({ id }) => ({ id, print: undefined }))
        : await savedQuestions(ids, content.get(pathOf(doc))).catch(() => null);
      if (!questions || questions.some((q) => !isId(q.id))) continue;
      const fields: GradeDoc["fields"] = {
        questionLookupKeys: questionLookupKeys(questions),
      };
      if (!draft && !ids.length) continue;
      if (!draft && ids.some((q) => !q.print)) {
        fields.questionPrints = {
          mapValue: {
            fields: Object.fromEntries(
              questions.map((q) => [q.id, text(q.print!)]),
            ),
          },
        };
      }
      writes.push(...testWrites(doc, fields));
    }
    if (writes.length) {
      const result = await firestore(env, "commit", { writes, transaction });
      committed = result.ok;
      if (!result.ok)
        return fail(
          "Testlar o‘zgardi yoki saqlanmadi. Qayta urinib ko‘ring.",
          result.status === 409 || result.status === 400 ? 409 : 503,
        );
    }
    return Response.json({
      prepared: writes.length,
      skipped: batch.length - writes.length,
      next: docs.length > size ? docs[size - 1].name.split("/").pop() : null,
    });
  } catch {
    return fail(
      "Savollar tarixini tayyorlab bo‘lmadi. Qayta urinib ko‘ring.",
      503,
    );
  } finally {
    if (transaction && !committed)
      await firestore(env, "rollback", { transaction });
  }
}
