import type { ServiceEnv } from "./google";
import { firestore } from "./groups";
import type { Env } from "./auth";

const fail = (error: string, status = 400) =>
  Response.json({ error }, { status });
const text = (value: string) => ({ stringValue: value });

export async function createQuestion(
  request: Request,
  env: Env & ServiceEnv,
  teacherId: string,
) {
  const body = (await request.json().catch(() => null)) as Record<
    string,
    unknown
  > | null;

  const topic = String(body?.topic ?? "").trim();
  const question = String(body?.text ?? "").trim();
  const type = body?.type;
  const options = Array.isArray(body?.options)
    ? body.options.map((option) => String(option).trim())
    : [];
  const correct = Array.isArray(body?.correct)
    ? [...new Set(body.correct.map(Number))]
    : [];

  if (!topic || topic.length > 60)
    return fail("Mavzuni kiriting (60 belgigacha)");
  if (!question || question.length > 1000)
    return fail("Savol matnini kiriting");
  if (
    options.length < 2 ||
    options.length > 6 ||
    options.some((o) => !o || o.length > 300)
  ) {
    return fail("2 tadan 6 tagacha to'ldirilgan variant kerak");
  }
  if (type !== "single" && type !== "multiple")
    return fail("Savol turi noto'g'ri");
  if (
    !correct.length ||
    correct.some((i) => !Number.isInteger(i) || i < 0 || i >= options.length)
  ) {
    return fail("To'g'ri javobni belgilang");
  }
  if (type === "single" && correct.length !== 1)
    return fail("Bitta to'g'ri javob belgilang");

  const id = crypto.randomUUID();
  const root = `projects/${env.VITE_FIREBASE_PROJECT_ID}/databases/(default)/documents`;
  const optionId = (index: number) => "abcdef"[index];

  const response = await firestore(env, "commit", {
    writes: [
      {
        update: {
          name: `${root}/questions/${id}`,
          fields: {
            teacherId: text(teacherId),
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
          name: `${root}/answerKeys/${id}`,
          fields: {
            teacherId: text(teacherId),
            correct: {
              arrayValue: { values: correct.map((i) => text(optionId(i))) },
            },
          },
        },
      },
    ],
  });
  if (!response.ok) return fail("Savol saqlanmadi", 500);

  return Response.json({ id }, { status: 201 });
}

type Value = {
  stringValue: string;
  arrayValue: { values: Value[] };
  mapValue: { fields: Record<string, Value> };
};
type Fields = Record<string, Value>;

export async function listQuestions(env: Env & ServiceEnv, teacherId: string) {
  async function query(collectionId: string) {
    const response = await firestore(env, "runQuery", {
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
    if (!response.ok) throw new Error("Firestore o'qilmadi");

    const rows = (await response.json()) as {
      document?: { name: string; fields: Fields };
    }[];
    return rows.flatMap(({ document }) =>
      document
        ? [{ id: document.name.split("/").pop()!, fields: document.fields }]
        : [],
    );
  }

  const [questions, keys] = await Promise.all([
    query("questions"),
    query("answerKeys"),
  ]);
  const correct = new Map(
    keys.map((key) => [
      key.id,
      key.fields.correct.arrayValue.values.map((v) => v.stringValue),
    ]),
  );

  return Response.json(
    questions.map(({ id, fields }) => ({
      id,
      topic: fields.topic.stringValue,
      text: fields.text.stringValue,
      type: fields.type.stringValue,
      options: fields.options.arrayValue.values.map((v) => ({
        id: v.mapValue.fields.id.stringValue,
        text: v.mapValue.fields.text.stringValue,
      })),
      correct: correct.get(id) ?? [],
    })),
  );
}
