import type { ServiceEnv } from "./google";
import { firestore } from "./groups";
import type { Env } from "./auth";

type Value = {
  stringValue?: string;
  integerValue?: string;
  booleanValue?: boolean;
  timestampValue?: string;
  arrayValue?: { values?: Value[] };
  mapValue?: { fields?: Record<string, Value> };
};
type Fields = Record<string, Value>;

const fail = (error: string, status = 400) =>
  Response.json({ error }, { status });
const text = (value: string): Value => ({ stringValue: value });
const list = (value?: Value) => value?.arrayValue?.values ?? [];

function shuffled<T>(items: T[]) {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export async function startAttempt(
  request: Request,
  env: Env & ServiceEnv,
  uid: string,
) {
  const testId = new URL(request.url).searchParams.get("testId") ?? "";
  if (!/^[0-9a-f-]{36}$/.test(testId)) return fail("Test topilmadi", 404);

  const root = `projects/${env.VITE_FIREBASE_PROJECT_ID}/databases/(default)/documents`;
  async function read(path: string) {
    const response = await firestore(env, "batchGet", {
      documents: [`${root}/${path}`],
    });
    if (!response.ok) throw new Error("Firestore o'qilmadi");
    const [row] = (await response.json()) as { found?: { fields: Fields } }[];
    return row.found?.fields;
  }

  const test = await read(`tests/${testId}`);
  if (test?.status.stringValue !== "published")
    return fail("Test topilmadi", 404);
  const member = await read(
    `groups/${test.groupId.stringValue}/members/${uid}`,
  );
  if (member?.status.stringValue !== "approved")
    return fail("Test topilmadi", 404);

  const content = await read(`testContent/${testId}`);
  if (!content) throw new Error("Test savollari topilmadi");
  const questions = list(content.questions).map((v) => v.mapValue!.fields!);

  const path = `attempts/${testId}_${uid}`;
  let attempt = await read(path);

  if (!attempt) {
    const now = Date.now();
    const closesAt = Date.parse(test.closesAt.timestampValue!);
    if (now < Date.parse(test.opensAt.timestampValue!))
      return fail("Test hali ochilmagan");
    if (now >= closesAt) return fail("Test yopilgan");

    const mix = <T>(items: T[]) =>
      test.shuffle.booleanValue ? shuffled(items) : items;
    const order = mix(questions).map((q) => ({
      mapValue: {
        fields: {
          id: q.id,
          options: {
            arrayValue: {
              values: mix(list(q.options)).map((o) => o.mapValue!.fields!.id),
            },
          },
        },
      },
    }));
    const deadline = Math.min(
      now + Number(test.duration.integerValue) * 60_000,
      closesAt,
    );

    await firestore(env, "commit", {
      writes: [
        {
          update: {
            name: `${root}/${path}`,
            fields: {
              testId: text(testId),
              studentId: text(uid),
              teacherId: test.teacherId,
              startedAt: { timestampValue: new Date(now).toISOString() },
              deadline: { timestampValue: new Date(deadline).toISOString() },
              status: text("active"),
              order: { arrayValue: { values: order } },
              answers: { mapValue: { fields: {} } },
            },
          },
          currentDocument: { exists: false },
        },
      ],
    });
    // Ikki marta bosilgan bo'lsa ham bitta urinish qoladi
    attempt = await read(path);
    if (!attempt) return fail("Test boshlanmadi, qayta urinib ko'ring", 500);
  }

  const remaining = Date.parse(attempt.deadline.timestampValue!) - Date.now();
  if (attempt.status.stringValue !== "active" || remaining <= 0) {
    return fail("Bu test uchun vaqtingiz tugagan");
  }

  const byId = new Map(questions.map((q) => [q.id.stringValue!, q]));
  return Response.json({
    title: test.title.stringValue,
    remaining,
    questions: list(attempt.order).map((item) => {
      const fields = item.mapValue!.fields!;
      const question = byId.get(fields.id.stringValue!)!;
      const options = new Map(
        list(question.options).map((o) => {
          const f = o.mapValue!.fields!;
          return [f.id.stringValue!, f.text.stringValue!];
        }),
      );
      return {
        id: fields.id.stringValue,
        text: question.text.stringValue,
        type: question.type.stringValue,
        options: list(fields.options).map((o) => ({
          id: o.stringValue,
          text: options.get(o.stringValue!),
        })),
      };
    }),
  });
}
