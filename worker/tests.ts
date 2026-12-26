import type { ServiceEnv } from "./google";
import { firestore } from "./groups";
import type { Env } from "./auth";

const fail = (error: string, status = 400) =>
  Response.json({ error }, { status });
const text = (value: string) => ({ stringValue: value });

type Fields = Record<
  string,
  { stringValue: string; integerValue: string; timestampValue: string }
>;

export async function createTest(
  request: Request,
  env: Env & ServiceEnv,
  teacherId: string,
) {
  const body = (await request.json().catch(() => null)) as Record<
    string,
    unknown
  > | null;

  const title = String(body?.title ?? "").trim();
  const groupId = String(body?.groupId ?? "");
  const duration = Number(body?.duration);
  const opensAt = new Date(String(body?.opensAt ?? ""));
  const closesAt = new Date(String(body?.closesAt ?? ""));
  const shuffle = body?.shuffle === true;
  const results = String(body?.results ?? "");
  const questionIds = Array.isArray(body?.questionIds)
    ? [...new Set(body.questionIds.map(String))]
    : [];
  const isId = (id: string) => /^[0-9a-f-]{36}$/.test(id);

  if (!title || title.length > 100) return fail("Test nomini kiriting");
  if (!isId(groupId)) return fail("Guruhni tanlang");
  if (!Number.isInteger(duration) || duration < 1 || duration > 300) {
    return fail("Davomiylik 1-300 daqiqa bo'lsin");
  }
  // Noto'g'ri sana NaN beradi va bu shartdan o'tmaydi
  if (!(closesAt.getTime() > opensAt.getTime())) {
    return fail("Yopilish vaqti ochilish vaqtidan keyin bo'lsin");
  }
  if (!["instant", "afterClose", "manual"].includes(results)) {
    return fail("Natija ko'rsatish turini tanlang");
  }
  if (
    !questionIds.length ||
    questionIds.length > 100 ||
    !questionIds.every(isId)
  ) {
    return fail("1 tadan 100 tagacha savol tanlang");
  }

  // Guruh va savollar shu o'qituvchinikimi?
  const root = `projects/${env.VITE_FIREBASE_PROJECT_ID}/databases/(default)/documents`;
  const found = await firestore(env, "batchGet", {
    documents: [
      `${root}/groups/${groupId}`,
      ...questionIds.map((id) => `${root}/questions/${id}`),
    ],
  });
  if (!found.ok) throw new Error("Firestore o'qilmadi");
  const rows = (await found.json()) as { found?: { fields: Fields } }[];
  if (
    rows.some((row) => row.found?.fields.teacherId.stringValue !== teacherId)
  ) {
    return fail("Guruh yoki savol topilmadi", 404);
  }

  const editId =
    request.method === "PUT"
      ? (new URL(request.url).searchParams.get("id") ?? "")
      : null;
  let current: { updateTime: string } | undefined;

  if (editId !== null) {
    if (!isId(editId)) return fail("Test topilmadi", 404);
    const response = await firestore(env, "batchGet", {
      documents: [`${root}/tests/${editId}`],
    });
    if (!response.ok) throw new Error("Firestore o'qilmadi");
    const [row] = (await response.json()) as {
      found?: { updateTime: string; fields: Fields };
    }[];
    if (row.found?.fields.teacherId.stringValue !== teacherId)
      return fail("Test topilmadi", 404);
    if (row.found.fields.status.stringValue !== "draft")
      return fail("Faqat qoralama tahrirlanadi");
    current = row.found;
  }
  const id = editId ?? crypto.randomUUID();
  const saved = await firestore(env, "commit", {
    writes: [
      {
        update: {
          name: `${root}/tests/${id}`,
          fields: {
            teacherId: text(teacherId),
            groupId: text(groupId),
            title: text(title),
            duration: { integerValue: String(duration) },
            opensAt: { timestampValue: opensAt.toISOString() },
            closesAt: { timestampValue: closesAt.toISOString() },
            shuffle: { booleanValue: shuffle },
            results: text(results),
            status: text("draft"),
            questionIds: { arrayValue: { values: questionIds.map(text) } },
          },
        },
        currentDocument: current
          ? { updateTime: current.updateTime }
          : { exists: false },
      },
    ],
  });
  if (!saved.ok) return fail("Test saqlanmadi", 500);

  return Response.json({ id }, { status: 201 });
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
  if (!response.ok) throw new Error("Firestore o'qilmadi");
  const rows = (await response.json()) as {
    document?: { name: string; fields: Fields };
  }[];

  return Response.json(
    rows.flatMap(({ document }) =>
      document
        ? [
            {
              id: document.name.split("/").pop()!,
              title: document.fields.title.stringValue,
              groupId: document.fields.groupId.stringValue,
              duration: Number(document.fields.duration.integerValue),
              opensAt: document.fields.opensAt.timestampValue,
              closesAt: document.fields.closesAt.timestampValue,
              status: document.fields.status.stringValue,
            },
          ]
        : [],
    ),
  );
}

type Value = {
  stringValue?: string;
  timestampValue?: string;
  arrayValue?: { values?: Value[] };
  mapValue?: { fields: Record<string, Value> };
  integerValue?: string;
  booleanValue?: boolean;
};
type Doc = { name: string; updateTime: string; fields: Record<string, Value> };

export async function handleTest(
  request: Request,
  env: Env & ServiceEnv,
  teacherId: string,
) {
  const id = new URL(request.url).searchParams.get("id") ?? "";
  if (!/^[0-9a-f-]{36}$/.test(id)) return fail("Test topilmadi", 404);

  const root = `projects/${env.VITE_FIREBASE_PROJECT_ID}/databases/(default)/documents`;

  async function read(paths: string[]) {
    const response = await firestore(env, "batchGet", {
      documents: paths.map((path) => `${root}/${path}`),
    });
    if (!response.ok) throw new Error("Firestore o'qilmadi");
    const rows = (await response.json()) as { found?: Doc }[];
    return new Map(
      rows.flatMap(({ found }) =>
        found ? [[found.name, found] as const] : [],
      ),
    );
  }

  const test = (await read([`tests/${id}`])).get(`${root}/tests/${id}`);
  if (!test || test.fields.teacherId.stringValue !== teacherId) {
    return fail("Test topilmadi", 404);
  }
  if (test.fields.status.stringValue !== "draft") {
    return fail("Test allaqachon e'lon qilingan");
  }
  // Shu orada test o'zgargan bo'lsa, amal bajarilmaydi
  const unchanged = { updateTime: test.updateTime };
  if (request.method === "GET") {
    const f = test.fields;
    return Response.json({
      title: f.title.stringValue,
      groupId: f.groupId.stringValue,
      duration: Number(f.duration.integerValue),
      opensAt: f.opensAt.timestampValue,
      closesAt: f.closesAt.timestampValue,
      shuffle: f.shuffle.booleanValue,
      results: f.results.stringValue,
      questionIds: f.questionIds.arrayValue?.values?.map((v) => v.stringValue),
    });
  }

  if (request.method === "DELETE") {
    const deleted = await firestore(env, "commit", {
      writes: [{ delete: test.name, currentDocument: unchanged }],
    });
    if (!deleted.ok) return fail("Test o'chirilmadi", 500);
    return Response.json({ ok: true });
  }

  if (request.method !== "POST") return fail("Ruxsat etilmagan amal", 405);

  if (Date.parse(test.fields.closesAt.timestampValue!) <= Date.now()) {
    return fail("Yopilish vaqti o'tib ketgan, testni qaytadan yarating");
  }

  const ids = test.fields.questionIds.arrayValue!.values!.map(
    (v) => v.stringValue!,
  );
  const docs = await read(
    ids.flatMap((q) => [`questions/${q}`, `answerKeys/${q}`]),
  );

  const questions: Value[] = [];
  const answers: Record<string, Value> = {};
  for (const q of ids) {
    const question = docs.get(`${root}/questions/${q}`);
    const key = docs.get(`${root}/answerKeys/${q}`);
    if (!question || !key) {
      return fail(
        "Testdagi savollardan biri bankdan o'chirilgan, testni qaytadan yarating",
      );
    }
    const { topic, text: body, type, options } = question.fields;
    questions.push({
      mapValue: { fields: { id: text(q), topic, text: body, type, options } },
    });
    answers[q] = key.fields.correct;
  }

  const saved = await firestore(env, "commit", {
    writes: [
      {
        update: {
          name: `${root}/testContent/${id}`,
          fields: { questions: { arrayValue: { values: questions } } },
        },
      },
      {
        update: {
          name: `${root}/testKeys/${id}`,
          fields: { answers: { mapValue: { fields: answers } } },
        },
      },
      {
        update: { name: test.name, fields: { status: text("published") } },
        updateMask: { fieldPaths: ["status"] },
        currentDocument: unchanged,
      },
    ],
  });
  if (!saved.ok) return fail("E'lon qilinmadi, sahifani yangilang", 500);

  return Response.json({ ok: true });
}
