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

  const id = crypto.randomUUID();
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
