import type { ServiceEnv } from "./google";
import { firestore } from "./groups";
import type { Env } from "./auth";
import { bankHistory, questionPrint, usageTests } from "./questionUsage";

const fail = (error: string, status = 400) =>
  Response.json({ error }, { status });
const text = (value: string) => ({ stringValue: value });

export function optionError(options: string[]) {
  const invalid = "2 tadan 6 tagacha to'ldirilgan variant kerak";
  if (options.length < 2 || options.length > 6) return invalid;
  const seen = new Map<string, number>();
  for (const [i, option] of options.entries()) {
    // Katta-kichik harflar va daraja belgilari (x², x2) ma’noni o‘zgartiradi.
    const label = option
      .normalize("NFC")
      .replace(/\u200b/gu, "")
      .trim()
      .replace(/\s+/gu, " ");
    if (!label || option.length > 300) return invalid;
    const first = seen.get(label);
    if (first !== undefined)
      return `${first + 1}- va ${i + 1}-variantlar bir xil. Turli javoblar kiriting.`;
    seen.set(label, i);
  }
}

async function isOwner(env: Env & ServiceEnv, id: string, teacherId: string) {
  if (!/^[0-9a-f-]{36}$/.test(id)) return false;
  const response = await firestore(env, "batchGet", {
    documents: [
      `projects/${env.VITE_FIREBASE_PROJECT_ID}/databases/(default)/documents/questions/${id}`,
    ],
  });
  if (!response.ok) throw new Error("Firestore o'qilmadi");
  const [row] = (await response.json()) as {
    found?: { fields: { teacherId: { stringValue: string } } };
  }[];
  return row.found?.fields.teacherId.stringValue === teacherId;
}

export async function deleteQuestion(
  request: Request,
  env: Env & ServiceEnv,
  teacherId: string,
) {
  const id = new URL(request.url).searchParams.get("id") ?? "";
  if (!(await isOwner(env, id, teacherId))) return fail("Savol topilmadi", 404);

  const root = `projects/${env.VITE_FIREBASE_PROJECT_ID}/databases/(default)/documents`;
  const response = await firestore(env, "commit", {
    writes: [
      { delete: `${root}/questions/${id}` },
      { delete: `${root}/answerKeys/${id}` },
    ],
  });
  if (!response.ok) return fail("Savol o'chirilmadi", 500);
  return Response.json({ ok: true });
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

  const topic = String(body?.topic ?? "").trim();
  const question = String(body?.text ?? "").trim();
  const type = body?.type;
  const options = Array.isArray(body?.options)
    ? body.options.map((option) =>
        typeof option === "string" ? option.trim() : "",
      )
    : [];
  const correct = Array.isArray(body?.correct)
    ? [...new Set(body.correct.map(Number))]
    : [];

  if (!topic || topic.length > 60)
    return fail("Mavzuni kiriting (60 belgigacha)");
  if (!question || question.length > 1000)
    return fail("Savol matnini kiriting");
  const invalid = optionError(options);
  if (invalid) return fail(invalid);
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

  const existingId = new URL(request.url).searchParams.get("id");
  if (
    request.method === "PUT" &&
    !(await isOwner(env, existingId ?? "", teacherId))
  ) {
    return fail("Savol topilmadi", 404);
  }
  const id = request.method === "PUT" ? existingId! : crypto.randomUUID();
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

// Savol va kalit alohida hujjatlar. Ikkalasining ham versiyasi muhim.
export function questionVersion(
  question: { updateTime: string },
  key: { updateTime: string },
) {
  return `${question.updateTime}|${key.updateTime}`;
}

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
      document?: { name: string; fields: Fields; updateTime: string };
    }[];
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

  const [questions, keys, tests] = await Promise.all([
    query("questions"),
    query("answerKeys"),
    usageTests(env, teacherId, "history"),
  ]);
  const keysById = new Map(keys.map((key) => [key.id, key]));
  const history = bankHistory(tests);

  return Response.json(
    await Promise.all(
      questions.map(async (question) => {
        const { id, fields } = question;
        const key = keysById.get(id);
        const version = key ? questionVersion(question, key) : null;
        return {
          id,
          version,
          usage: history({
            id,
            version,
            print: await questionPrint(fields),
          }),
          topic: fields.topic.stringValue,
          text: fields.text.stringValue,
          type: fields.type.stringValue,
          options: fields.options.arrayValue.values.map((v) => ({
            id: v.mapValue.fields.id.stringValue,
            text: v.mapValue.fields.text.stringValue,
          })),
          correct:
            key?.fields.correct?.arrayValue?.values?.map(
              (v) => v.stringValue,
            ) ?? [],
        };
      }),
    ),
  );
}
