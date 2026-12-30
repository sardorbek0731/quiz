import type { ServiceEnv } from "./google";
import { firestore, firestoreRows, writeConflict } from "./groups";
import type { Env } from "./auth";
import { optionError, questionDetails, questionVersion } from "./questions";
import {
  draftDifferences,
  isId,
  parseDraft,
  publishError,
  type Draft,
} from "./draft";
import { timingMode } from "./timing";
import { analysisModeOf } from "./analysisPolicy";
import {
  testKindOf,
  questionPrint,
  priorExposure,
  usagePath,
  usageChange,
} from "./questionUsage";
import { questionLookupKeys } from "./questionLookup";
import { scorePolicyOf, historyPageSize } from "./grades";

const rootOf = (env: Env) =>
  `projects/${env.VITE_FIREBASE_PROJECT_ID}/databases/(default)/documents`;
const fail = (error: string, status = 400) =>
  Response.json({ error }, { status });
const text = (value: string) => ({ stringValue: value });

type Value = {
  stringValue?: string;
  timestampValue?: string;
  arrayValue?: { values?: Value[] };
  mapValue?: { fields: Record<string, Value> };
  integerValue?: string;
  booleanValue?: boolean;
};
type Doc = { name: string; updateTime: string; fields: Record<string, Value> };

async function read(
  env: Env & ServiceEnv,
  paths: string[],
  forPublish = false,
) {
  const docs = new Map<string, Doc>();
  if (!paths.length) return { docs };
  const root = rootOf(env);
  const pending = new Set(paths.map((path) => `${root}/${path}`));
  const response = await firestore(env, "batchGet", {
    documents: [...pending],
    ...(forPublish && { newTransaction: { readWrite: {} } }),
  });
  const rows = await firestoreRows<{
    found?: Doc;
    missing?: string;
    transaction?: string;
  }>(response);
  for (const { found, missing, transaction } of rows) {
    const name = found?.name ?? missing;
    if (!name && transaction) continue;
    if (!name || !pending.delete(name))
      throw new Error("Hujjat manzili mos emas.");
    if (found) docs.set(found.name, found);
  }
  if (pending.size) throw new Error("Qoralama ma’lumotlari to‘liq olinmadi.");
  return { docs, transaction: rows[0]?.transaction };
}

const questionPaths = (ids: string[]) =>
  ids.flatMap((id) => [`questions/${id}`, `answerKeys/${id}`]);

// Tanlangan savollar uchun bankdagi boshqa savollar va foydalanish
// tarixini o‘qimaymiz. Saqlangan tasdiqlarni joriy versiyaga almashtirmaymiz.
async function selectedQuestions(
  env: Env & ServiceEnv,
  teacherId: string,
  ids: string[],
) {
  if (ids.length > 100 || !ids.every(isId))
    throw new Error("Savollar ro‘yxati noto‘g‘ri.");
  const root = rootOf(env);
  const { docs } = await read(env, questionPaths(ids));
  return ids.flatMap((id) => {
    const question = docs.get(`${root}/questions/${id}`);
    if (question?.fields.teacherId?.stringValue !== teacherId) return [];
    const key = docs.get(`${root}/answerKeys/${id}`);
    const ownKey =
      key?.fields.teacherId?.stringValue === teacherId ? key : undefined;
    return [{ id, ...questionDetails(question, ownKey) }];
  });
}

function summary(f: Doc["fields"]) {
  return {
    title: f.title.stringValue!,
    groupId: f.groupId?.stringValue ?? "",
    duration: f.duration ? Number(f.duration.integerValue) : null,
    opensAt: f.opensAt?.timestampValue ?? "",
    closesAt: f.closesAt?.timestampValue ?? "",
    timingMode: timingMode(f),
    results: f.results?.stringValue ?? "afterClose",
    analysisMode: analysisModeOf(f),
    testKind: testKindOf(f),
    scorePolicy: scorePolicyOf(f),
  };
}

function readDraft(f: Doc["fields"]): Draft {
  return {
    ...summary(f),
    shuffleQuestions:
      f.shuffleQuestions?.booleanValue ?? f.shuffle?.booleanValue ?? true,
    shuffleOptions:
      f.shuffleOptions?.booleanValue ?? f.shuffle?.booleanValue ?? true,
    questionIds:
      f.questionIds?.arrayValue?.values?.map((v) => v.stringValue!) ?? [],
    questionVersions: Object.fromEntries(
      Object.entries(f.questionVersions?.mapValue?.fields ?? {}).map(
        ([id, version]) => [id, version.stringValue!],
      ),
    ),
  };
}

function draftConflict(
  error: string,
  differences?: string[],
  status = 409,
  review?: number[],
) {
  return Response.json(
    { code: "DRAFT_CONFLICT", error, differences, review },
    { status },
  );
}

// Bir xil yaratish so‘rovi ikki marta yetib kelsa, avvalgi yozuvni
// qaytaramiz. O‘chirilgan yoki e’lon qilingan qoralamani tiklamaymiz.
async function resolveSaveConflict(
  env: Env & ServiceEnv,
  teacherId: string,
  editId: string | null,
  receiptPath: string,
  draft: Draft,
  review: number[],
) {
  const root = rootOf(env);
  let id = editId;
  if (!id) {
    const { docs } = await read(env, [receiptPath]);
    const receipt = docs.get(`${root}/${receiptPath}`);
    id = receipt?.fields.testId?.stringValue ?? null;
    if (!id || !isId(id)) return fail("Saqlashni tekshirib bo‘lmadi.", 503);
  }
  const saved = (await read(env, [`tests/${id}`])).docs.get(
    `${root}/tests/${id}`,
  );
  if (
    saved?.fields.teacherId?.stringValue !== teacherId ||
    saved.fields.status.stringValue !== "draft"
  )
    return draftConflict("Avval saqlangan qoralama endi mavjud emas.");

  const differences = draftDifferences(readDraft(saved.fields), draft);
  if (editId)
    return draftConflict(
      "Saqlash vaqtida qoralama boshqa oynada o‘zgardi.",
      differences,
      409,
      review,
    );
  if (!differences.length) return Response.json({ id, review });
  return draftConflict(
    "Avval saqlangan qoralama bu nusxadan farq qiladi.",
    differences,
  );
}

export async function createTest(
  request: Request,
  env: Env & ServiceEnv,
  teacherId: string,
) {
  const body = (await request.json().catch(() => null)) as Record<
    string,
    unknown
  > | null;

  if (!body) return fail("So'rov noto'g'ri");
  const draft = parseDraft(body);
  if (typeof draft === "string") return fail(draft);
  const { groupId, duration, opensAt, closesAt, questionIds } = draft;
  const root = rootOf(env);
  const editId =
    request.method === "PUT"
      ? (new URL(request.url).searchParams.get("id") ?? "")
      : null;
  if (editId !== null && !isId(editId)) return fail("Test topilmadi", 404);
  const requestId = request.headers.get("X-Draft-Request");
  if (
    !editId &&
    !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(requestId ?? "")
  )
    return fail("Yaratish so‘rovi aniqlanmadi. Sahifani yangilang.");
  const receipt = `draftCreations/${teacherId}_${requestId}`;
  const paths = [
    ...(editId ? [`tests/${editId}`] : []),
    ...(groupId ? [`groups/${groupId}`] : []),
    ...questionPaths(questionIds),
  ];
  const { docs } = await read(env, paths);
  const current = docs.get(`${root}/tests/${editId}`);
  if (editId && current?.fields.teacherId.stringValue !== teacherId) {
    return draftConflict("Qoralama topilmadi.", undefined, 404);
  }
  if (current && current.fields.status.stringValue !== "draft")
    return draftConflict("Faqat qoralama tahrirlanadi", undefined, 400);
  const previous = current && readDraft(current.fields);
  if (
    groupId &&
    docs.get(`${root}/groups/${groupId}`)?.fields.teacherId.stringValue !==
      teacherId
  ) {
    return fail("Guruh topilmadi", 404);
  }
  const versions: Record<string, Value> = {};
  const review: number[] = [];
  for (const [index, q] of questionIds.entries()) {
    const question = docs.get(`${root}/questions/${q}`);
    const key = docs.get(`${root}/answerKeys/${q}`);
    const own = question?.fields.teacherId?.stringValue === teacherId;
    // Eski qoralamalarda o‘chirilgan savolga tegishli hujjat umuman yo‘q.
    const removed = question
      ? question.fields.removedBy?.stringValue === teacherId
      : previous?.questionIds.includes(q);
    if (!own && !removed) {
      return fail("Savol topilmadi. Savollar bankini yangilang.", 404);
    }
    const version = draft.questionVersions[q] ?? previous?.questionVersions[q];
    if (version) versions[q] = text(version);
    if (
      !own ||
      key?.fields.teacherId?.stringValue !== teacherId ||
      !key.fields.correct?.arrayValue?.values?.length ||
      version !== questionVersion(question, key)
    )
      review.push(index + 1);
  }
  if (
    current &&
    previous &&
    (!current.updateTime || body.revision !== current.updateTime)
  )
    return draftConflict(
      "Qoralama boshqa oynada o‘zgargan.",
      draftDifferences(previous, draft),
      409,
      review,
    );
  const id = editId ?? crypto.randomUUID();
  const saved = await firestore(env, "commit", {
    writes: [
      // Faqat yaratishda. So‘rov belgisi va qoralama birga saqlanadi.
      ...(!editId
        ? [
            {
              update: {
                name: `${root}/${receipt}`,
                fields: { testId: text(id) },
              },
              currentDocument: { exists: false },
            },
          ]
        : []),
      {
        update: {
          name: `${root}/tests/${id}`,
          fields: {
            teacherId: text(teacherId),
            title: text(draft.title),
            ...(groupId && { groupId: text(groupId) }),
            ...(duration !== null && {
              duration: { integerValue: String(duration) },
            }),
            ...(opensAt && { opensAt: { timestampValue: opensAt } }),
            ...(closesAt && { closesAt: { timestampValue: closesAt } }),
            timingMode: text(draft.timingMode),
            testKind: text(
              body.testKind === undefined && previous
                ? previous.testKind
                : draft.testKind,
            ),
            analysisMode: text(
              body.analysisMode === undefined && previous
                ? previous.analysisMode
                : draft.analysisMode,
            ),
            scorePolicy: text(
              body.scorePolicy === undefined && previous
                ? previous.scorePolicy
                : draft.scorePolicy,
            ),
            shuffleQuestions: { booleanValue: draft.shuffleQuestions },
            shuffleOptions: { booleanValue: draft.shuffleOptions },
            results: text(
              body.results == null && previous
                ? previous.results
                : draft.results,
            ),
            status: text("draft"),
            questionLookupKeys: questionLookupKeys(
              questionIds.map((id) => ({ id })),
            ),
            questionIds: { arrayValue: { values: questionIds.map(text) } },
            questionVersions: { mapValue: { fields: versions } },
          },
        },
        currentDocument: current
          ? { updateTime: current.updateTime }
          : { exists: false },
      },
    ],
  });
  if (!saved.ok) {
    if (await writeConflict(saved))
      return resolveSaveConflict(
        env,
        teacherId,
        editId,
        receipt,
        draft,
        review,
      );
    return fail("Test saqlanmadi", 500);
  }

  return Response.json({ id, review }, { status: 201 });
}

export async function listTests(env: Env & ServiceEnv, teacherId: string) {
  const response = await firestore(env, "runQuery", {
    structuredQuery: {
      from: [{ collectionId: "tests" }],
      where: {
        fieldFilter: {
          field: { fieldPath: "teacherId" },
          op: "EQUAL",
          value: text(teacherId),
        },
      },
    },
  });
  const rows = await firestoreRows<{ document?: Doc }>(response);
  return Response.json(
    rows.flatMap(({ document }) =>
      document
        ? [
            {
              id: document.name.split("/").pop()!,
              ...summary(document.fields),
              analysisOpenedAt:
                document.fields.analysisOpenedAt?.timestampValue,
              status: document.fields.status.stringValue,
              revision: document.updateTime,
            },
          ]
        : [],
    ),
  );
}

export async function handleTest(
  request: Request,
  env: Env & ServiceEnv,
  teacherId: string,
) {
  const id = new URL(request.url).searchParams.get("id") ?? "";
  if (!isId(id)) return fail("Test topilmadi", 404);

  const root = rootOf(env);
  const loaded = await read(env, [`tests/${id}`]);
  const test = loaded.docs.get(`${root}/tests/${id}`);
  if (!test || test.fields.teacherId.stringValue !== teacherId) {
    return fail("Test topilmadi", 404);
  }
  if (test.fields.status.stringValue !== "draft") {
    return fail("Test allaqachon e'lon qilingan");
  }
  const revision = request.headers.get("X-Draft-Revision");
  if (request.method !== "GET" && (!revision || revision !== test.updateTime)) {
    return fail("Qoralama o'zgargan. Yangilangan testni tekshiring.", 409);
  }
  const unchanged = { updateTime: test.updateTime };
  if (request.method === "GET") {
    const draft = readDraft(test.fields);
    const selected =
      new URL(request.url).searchParams.get("selected") === "1"
        ? await selectedQuestions(env, teacherId, draft.questionIds).catch(
            () => null,
          )
        : undefined;
    return Response.json(
      {
        ...draft,
        selected,
        revision: test.updateTime,
      },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  }

  if (request.method === "DELETE") {
    const deleted = await firestore(env, "commit", {
      writes: [{ delete: test.name, currentDocument: unchanged }],
    });
    if (!deleted.ok) {
      if (await writeConflict(deleted))
        return fail("Qoralama o‘zgardi. Ro‘yxatni tekshiring.", 409);
      return fail("Test o'chirilmadi", 500);
    }
    return Response.json({ ok: true });
  }

  if (request.method !== "POST") return fail("Ruxsat etilmagan amal", 405);

  const draft = parseDraft({
    ...readDraft(test.fields),
    scorePolicy: test.fields.scorePolicy?.stringValue ?? "latest",
  });
  if (typeof draft === "string") return fail(draft);
  const error = publishError(draft);
  if (error) return fail(error);

  const ids = draft.questionIds;
  // O'qishdan keyin bank o'zgarsa, tranzaksiya eskirgan nusxani e'lon qilmaydi.
  const { docs, transaction } = await read(
    env,
    [`groups/${draft.groupId}`, usagePath(teacherId), ...questionPaths(ids)],
    true,
  );
  if (!transaction) return fail("E'lon qilishni boshlab bo'lmadi", 500);
  async function cancel(message: string, status = 409) {
    await firestore(env, "rollback", { transaction });
    return fail(message, status);
  }
  if (
    docs.get(`${root}/groups/${draft.groupId}`)?.fields.teacherId
      .stringValue !== teacherId
  ) {
    return cancel("Guruh topilmadi", 404);
  }

  const questions: Value[] = [];
  const prints: Record<string, Value> = {};
  const answers: Record<string, Value> = {};
  for (const q of ids) {
    const question = docs.get(`${root}/questions/${q}`);
    const key = docs.get(`${root}/answerKeys/${q}`);
    if (
      question?.fields.teacherId?.stringValue !== teacherId ||
      key?.fields.teacherId?.stringValue !== teacherId
    ) {
      return cancel(
        `${questions.length + 1}-savol yoki kalit topilmadi. Qoralamani tahrirlang.`,
      );
    }
    if (
      !key.fields.correct?.arrayValue?.values?.length ||
      draft.questionVersions[q] !== questionVersion(question, key)
    ) {
      return cancel(
        `${questions.length + 1}-savolni tahrirlash oynasida tekshirib tasdiqlang.`,
      );
    }
    const { topic, text: body, type, options } = question.fields;
    const invalid = optionError(
      (options?.arrayValue?.values ?? []).map(
        (o) => o.mapValue?.fields.text?.stringValue ?? "",
      ),
    );
    if (invalid) return cancel(`${questions.length + 1}-savol. ${invalid}`);
    const signature = await questionPrint(question.fields);
    if (!signature) return cancel("Savol matni va variantlarini tekshiring.");
    prints[q] = text(signature);
    questions.push({
      mapValue: { fields: { id: text(q), topic, text: body, type, options } },
    });
    answers[q] = key.fields.correct;
  }

  const questionPrints = { mapValue: { fields: prints } };
  let exposure;
  try {
    exposure = await priorExposure(
      env,
      { ...test, fields: { ...test.fields, questionPrints } },
      transaction,
    );
  } catch {
    return cancel(
      "Savollar tarixini tekshirib bo‘lmadi. Qayta urinib ko‘ring.",
      503,
    );
  }
  // Tasdiq faqat o‘qituvchi ko‘rgan qoralama va ogohlantirishga tegishli.
  const confirmation =
    exposure.revision && exposure.revision + "." + test.updateTime;
  if (
    confirmation &&
    request.headers.get("X-Reuse-Revision") !== confirmation
  ) {
    await firestore(env, "rollback", { transaction });
    return Response.json(
      {
        code: "REUSED_QUESTIONS",
        error: "Tanlangan savollar avval boshqa test tahlilida ochilgan.",
        sources: exposure.sources,
        revision: confirmation,
      },
      { status: 409 },
    );
  }
  const saved = await firestore(env, "commit", {
    transaction,
    writes: [
      usageChange(root, teacherId),
      {
        update: {
          name: `${root}/testContent/${id}`,
          fields: { questions: { arrayValue: { values: questions } } },
        },
      },
      {
        update: {
          name: `${root}/testKeys/${id}`,
          fields: {
            answers: { mapValue: { fields: answers } },
            keyVersion: { integerValue: "1" },
          },
        },
      },
      {
        update: {
          name: test.name,
          fields: {
            status: text("published"),
            testKind: text(draft.testKind),
            questionPrints,
            questionLookupKeys: questionLookupKeys(
              ids.map((id) => ({ id, print: prints[id].stringValue })),
            ),
            ...(exposure.revision && {
              acceptedExposure: text(exposure.revision),
            }),
            analysisMode: text(draft.analysisMode),
            scorePolicy: text(draft.scorePolicy),
            historyPageSize: { integerValue: String(historyPageSize) },
            keyVersion: { integerValue: "1" },
          },
        },
        updateMask: {
          fieldPaths: [
            "status",
            "testKind",
            "questionPrints",
            "questionLookupKeys",
            ...(exposure.revision ? ["acceptedExposure"] : []),
            "analysisMode",
            "scorePolicy",
            "historyPageSize",
            "keyVersion",
          ],
        },
        currentDocument: unchanged,
      },
    ],
  });
  if (!saved.ok)
    return cancel(
      "E'lon qilinmadi. Qoralamani qayta tekshiring.",
      (await writeConflict(saved)) ? 409 : 500,
    );

  return Response.json({ ok: true });
}
