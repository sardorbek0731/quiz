import { hasVisibleText } from "../src/shared/identity.ts";
import type { ServiceEnv } from "./google";
import {
  checkedFirestoreRows,
  firestore,
  queryRows,
  rootOf,
  scheduleChange,
  writeConflict,
} from "./groups";
import type { Env } from "./auth";
import {
  checkBankQuestion,
  questionDetails,
  questionVersion,
} from "./questions";
import { publicationContent } from "./publication";
import { scheduleRecord } from "./scheduleHistory";
import { pageKey, signText } from "./pageToken";
import {
  draftDifferences,
  isId,
  parseDraft,
  publishError,
  type Draft,
} from "./draft";
import { timingMode } from "./timing";
import { teacherStates } from "./testState";
import { effectiveTest } from "./releaseRounds";
import { analysisModeOf } from "./analysisPolicy";
import {
  testKindOf,
  priorExposure,
  usagePath,
  usageChange,
} from "./questionUsage";
import { questionLookupKeys } from "./questionLookup";
import {
  gradeRequirements,
  scorePolicyOf,
  historyPageSize,
  type GradeDoc as Doc,
  type GradeValue as Value,
} from "./grades";

const fail = (error: string, status = 400) =>
  Response.json({ error }, { status });
const text = (value: string) => ({ stringValue: value });

async function read(
  env: Env & ServiceEnv,
  paths: string[],
  transactional = false,
) {
  const docs = new Map<string, Doc>();
  if (!paths.length) return { docs };
  const root = rootOf(env);
  const pending = new Set(paths.map((path) => `${root}/${path}`));
  const response = await firestore(env, "batchGet", {
    documents: [...pending],
    ...(transactional && { newTransaction: { readWrite: {} } }),
  });
  if (!response.ok) throw new Error("Firestore o‘qilmadi.");
  const raw: unknown = await response.json();
  // Oqim keyingi satrda uzilsa ham birinchi satrdagi tranzaksiyani yopamiz.
  const transaction: string | undefined =
    transactional && Array.isArray(raw) ? raw[0]?.transaction : undefined;
  try {
    const rows = checkedFirestoreRows<{
      found?: Doc;
      missing?: string;
      transaction?: string;
    }>(raw);
    for (const { found, missing, transaction: marker } of rows) {
      const name = found?.name ?? missing;
      if (!name && marker) continue;
      if (!name || !pending.delete(name))
        throw new Error("Hujjat manzili mos emas.");
      if (found) docs.set(found.name, found);
    }
    if (pending.size) throw new Error("Qoralama ma’lumotlari to‘liq olinmadi.");
    return { docs, transaction };
  } catch (error) {
    if (transaction) await firestore(env, "rollback", { transaction });
    throw error;
  }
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
    title: f.title?.stringValue ?? "",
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
  // Do not attach a draft to a group archived or deleted during the save.
  const { docs, transaction } = await read(env, paths, !!groupId);
  if (groupId && !transaction) return fail("Guruh tekshirilmadi.", 503);
  let committed = false;
  try {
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
    if (
      groupId &&
      previous?.groupId !== groupId &&
      docs.get(`${root}/groups/${groupId}`)?.fields.archived?.booleanValue
    )
      return fail("Guruh arxivda. Faol guruhni tanlang.", 409);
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
      const version =
        draft.questionVersions[q] ?? previous?.questionVersions[q];
      if (version) versions[q] = text(version);
      if (
        !own ||
        key?.fields.teacherId?.stringValue !== teacherId ||
        version !== questionVersion(question, key) ||
        checkBankQuestion(question.fields, key.fields.correct).issue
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
      transaction,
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

    committed = true;
    return Response.json({ id, review }, { status: 201 });
  } finally {
    if (transaction && !committed)
      await firestore(env, "rollback", { transaction }).catch(() => null);
  }
}

export async function listTests(
  env: Env & ServiceEnv,
  teacherId: string,
  params?: URLSearchParams,
) {
  const archive = params?.get("archive") === "1";
  const after = params?.get("after");
  if (
    (params?.has("archive") && !archive) ||
    (after != null && (!archive || !isId(after)))
  )
    return fail("Arxiv sahifasi noto‘g‘ri.");
  const size = 20;
  // Eski testlarda ham status bor. Alohida belgi qo‘shish uchun ularni
  // yalpi qayta yozmaymiz va asosiy ro‘yxatga arxivni yuklamaymiz.
  const statuses = ["draft", "published", "cancelled"];
  const equals = (fieldPath: string, value: string) => ({
    fieldFilter: { field: { fieldPath }, op: "EQUAL", value: text(value) },
  });
  type Row = { document?: Doc; readTime?: string };
  const query = (status?: string, readTime?: string) =>
    firestore(env, "runQuery", {
      readTime,
      structuredQuery: {
        from: [{ collectionId: "tests" }],
        where: {
          compositeFilter: {
            op: "AND",
            filters: [
              equals("teacherId", teacherId),
              status
                ? equals("status", status)
                : {
                    fieldFilter: {
                      field: { fieldPath: "status" },
                      op: "IN",
                      value: { arrayValue: { values: statuses.map(text) } },
                    },
                  },
            ],
          },
        },
        ...(archive && {
          orderBy: [
            { field: { fieldPath: "__name__" }, direction: "ASCENDING" },
          ],
          ...(after && {
            startAt: {
              values: [{ referenceValue: `${rootOf(env)}/tests/${after}` }],
              before: false,
            },
          }),
          limit: size + 1,
        }),
      },
    });
  const response = await query(archive ? "archived" : undefined);
  let rows: Row[];
  if (!archive && response.status === 400) {
    const { error } = (await response.json()) as {
      error?: { status?: string; message?: string };
    };
    if (
      error?.status !== "FAILED_PRECONDITION" ||
      !/requires an index/i.test(error.message ?? "")
    )
      throw new Error("Testlar ro‘yxati olinmadi.");
    // IN uchun indeks yetishmasa ham arxivni yuklamaymiz. Uchala
    // holatni ayni vaqtda o‘qish test takrorlanishi yoki tushib qolishidan saqlaydi.
    const first = await queryRows(await query(statuses[0]));
    const readTime = first.at(-1)?.readTime;
    if (!readTime) throw new Error("Ro‘yxat vaqti olinmadi.");
    const rest = await Promise.all(
      statuses
        .slice(1)
        .map(async (status) => queryRows(await query(status, readTime))),
    );
    rows = [...first, ...rest.flat()];
  } else rows = await queryRows(response);
  const docs = rows.flatMap(({ document }) =>
    document ? [effectiveTest(document)] : [],
  );
  const states = archive
    ? undefined
    : await teacherStates(env, docs, rows.at(-1)?.readTime);
  const items = (archive ? docs.slice(0, size) : docs).map((document) => {
    const id = document.name.split("/").pop()!;
    return {
      id,
      ...summary(document.fields),
      questionCount: gradeRequirements(document.fields).total,
      ...(states?.get(id) ?? {
        phase: "archived",
        archivedAt:
          document.fields.archive?.mapValue?.fields?.at?.timestampValue,
      }),
      analysisOpenedAt: document.fields.analysisOpenedAt?.timestampValue,
      cancelledAt: document.fields.cancelledAt?.timestampValue,
      status: document.fields.status.stringValue,
      revision: document.updateTime,
    };
  });
  return Response.json(
    archive
      ? { items, next: docs.length > size ? items[size - 1].id : null }
      : items,
    { headers: { "Cache-Control": "private, no-store" } },
  );
}

export async function handleTest(
  request: Request,
  env: Env & ServiceEnv,
  teacherId: string,
) {
  const params = new URL(request.url).searchParams;
  const id = params.get("id") ?? "";
  if (!isId(id)) return fail("Test topilmadi", 404);

  const root = rootOf(env);
  const loaded = await read(env, [`tests/${id}`]);
  const test = loaded.docs.get(`${root}/tests/${id}`);
  if (!test || test.fields.teacherId.stringValue !== teacherId) {
    return fail("Test topilmadi", 404);
  }
  const preview =
    request.method === "GET" && params.get("publishReview") === "1";
  if (
    request.method === "DELETE" &&
    (test.fields.status?.stringValue !== "draft" ||
      test.fields.archive ||
      test.fields.keyVersion ||
      test.fields.cancelledAt)
  )
    return fail("Faqat qoralamani o‘chirish mumkin. Ro‘yxatni yangilang.", 409);
  if (test.fields.status.stringValue !== "draft")
    return fail("Test allaqachon e'lon qilingan", preview ? 409 : 400);
  const revision = request.headers.get("X-Draft-Revision");
  if (
    (preview || request.method !== "GET") &&
    (!revision || revision !== test.updateTime)
  ) {
    return fail("Qoralama o'zgargan. Yangilangan testni tekshiring.", 409);
  }
  const unchanged = { updateTime: test.updateTime };
  if (request.method === "GET" && !preview) {
    const draft = readDraft(test.fields);
    const selected =
      params.get("selected") === "1"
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

  if (request.method !== "POST" && !preview)
    return fail("Ruxsat etilmagan amal", 405);

  const draft = parseDraft({
    ...readDraft(test.fields),
    scorePolicy: test.fields.scorePolicy?.stringValue ?? "latest",
    timingMode: test.fields.timingMode?.stringValue ?? "fixed",
    testKind: test.fields.testKind?.stringValue ?? "control",
    analysisMode: test.fields.analysisMode?.stringValue ?? "closed",
  });
  if (typeof draft === "string") return fail(draft);
  const error = publishError(draft);
  if (error) return fail(error);
  if (test.fields.gradeSet)
    return fail("Baholash sozlamalarini tekshiring.", 409);

  const ids = draft.questionIds;
  // Tasdiqni kutayotganda tranzaksiya ochiq qolmaydi. Yakuniy so‘rov
  // ayni qoidalarni yangi tranzaksiyada qayta tekshiradi.
  const batch = await read(
    env,
    [`groups/${draft.groupId}`, usagePath(teacherId), ...questionPaths(ids)],
    true,
  ).catch(() => null);
  if (!batch?.transaction)
    return fail(
      "Guruh va savollarni tekshirib bo‘lmadi. Qayta urinib ko‘ring.",
      503,
    );
  const { docs, transaction } = batch;
  let committed = false;
  try {
    const group = docs.get(`${root}/groups/${draft.groupId}`)?.fields;
    if (group?.teacherId?.stringValue !== teacherId)
      return fail("Guruh topilmadi", 404);
    if (group.archived?.booleanValue)
      return fail("Testni e’lon qilish uchun guruhni tiklang.", 409);
    if (!hasVisibleText(group.name?.stringValue))
      return fail("E’lon qilishdan oldin guruh nomini tuzating.", 409);
    const content = await publicationContent(draft, teacherId, root, docs);
    if (typeof content === "string") return fail(content, 409);
    const { questions, answers, prints, duplicates } = content;
    const questionPrints = { mapValue: { fields: prints } };
    const exposure = await priorExposure(
      env,
      { ...test, fields: { ...test.fields, questionPrints } },
      transaction,
    ).catch(() => null);
    if (!exposure)
      return fail(
        "Savollar tarixini tekshirib bo‘lmadi. Qayta urinib ko‘ring.",
        503,
      );

    const { questionIds, questionVersions, ...settings } = draft;
    const details = {
      ...settings,
      groupName: group.name.stringValue,
      questionCount: ids.length,
      opensNow: Date.parse(draft.opensAt) <= Date.now(),
      duplicates,
      similar: content.similar,
      allCorrect: content.allCorrect,
      sources: exposure.sources,
    };
    const confirmation = await signText(
      await pageKey(env, "test-publication", [teacherId, id]),
      JSON.stringify([
        test.updateTime,
        questionIds,
        questionVersions,
        exposure.revision,
        details,
      ]),
    );
    const expired = publishError(draft);
    if (expired) return fail(expired);
    const missingConsent =
      draft.testKind === "control" &&
      duplicates.length > 0 &&
      request.headers.get("X-Confirm-Duplicates") !== "1";
    if (
      preview ||
      missingConsent ||
      request.headers.get("X-Publish-Revision") !== confirmation
    ) {
      return Response.json(
        {
          ...details,
          revision: confirmation,
          code: exposure.revision ? "REUSED_QUESTIONS" : "PUBLISH_REVIEW",
          ...(!preview && {
            error: missingConsent
              ? "Takroriy savollar bahosini tasdiqlang."
              : "E’lon qilishdan oldin ma’lumotlarni qayta tekshiring.",
          }),
        },
        {
          status: preview ? 200 : 409,
          headers: { "Cache-Control": "private, no-store" },
        },
      );
    }

    const event = scheduleRecord(root, test, "publish", {
      opensAt: test.fields.opensAt,
      closesAt: test.fields.closesAt,
    });
    if (event instanceof Response) return event;
    const saved = await firestore(env, "commit", {
      transaction,
      writes: [
        usageChange(root, teacherId),
        scheduleChange(`${root}/groups/${draft.groupId}`),
        event.write,
        {
          currentDocument: { exists: false },
          update: {
            name: `${root}/testContent/${id}`,
            fields: { questions: { arrayValue: { values: questions } } },
          },
        },
        {
          currentDocument: { exists: false },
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
              scheduleCount: event.count,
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
              "scheduleCount",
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
    committed = saved.ok;
    if (!committed)
      return fail(
        "E'lon qilinmadi. Qoralamani qayta tekshiring.",
        (await writeConflict(saved)) ? 409 : 500,
      );
    return Response.json({ ok: true });
  } finally {
    if (!committed) await firestore(env, "rollback", { transaction });
  }
}
