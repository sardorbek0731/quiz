import type { ServiceEnv } from "./google";
import { firestore } from "./groups";
import type { Env } from "./auth";

type Value = {
  stringValue?: string;
  arrayValue?: { values?: Value[] };
  mapValue?: { fields?: Record<string, Value> };
};
type Doc = { name: string; updateTime: string; fields: Record<string, Value> };

const fail = (error: string, status = 400) =>
  Response.json({ error }, { status });
const list = (value?: Value) => value?.arrayValue?.values ?? [];
const strings = (value?: Value) => list(value).map((v) => v.stringValue!);
const array = (items: string[]) => ({
  arrayValue: { values: items.map((stringValue) => ({ stringValue })) },
});

export async function handleKey(
  request: Request,
  env: Env & ServiceEnv,
  teacherId: string,
) {
  const testId = new URL(request.url).searchParams.get("testId") ?? "";
  if (!/^[0-9a-f-]{36}$/.test(testId)) return fail("Test topilmadi", 404);

  const root = `projects/${env.VITE_FIREBASE_PROJECT_ID}/databases/(default)/documents`;

  const found = await firestore(env, "batchGet", {
    documents: ["tests", "testContent", "testKeys"].map(
      (c) => `${root}/${c}/${testId}`,
    ),
  });
  if (!found.ok) throw new Error("Firestore o'qilmadi");
  const rows = (await found.json()) as { found?: Doc }[];
  const docs = new Map(
    rows.flatMap((r) => (r.found ? [[r.found.name, r.found] as const] : [])),
  );
  const test = docs.get(`${root}/tests/${testId}`);
  const content = docs.get(`${root}/testContent/${testId}`);
  const key = docs.get(`${root}/testKeys/${testId}`);
  if (test?.fields.teacherId.stringValue !== teacherId || !content || !key) {
    return fail("Test topilmadi", 404);
  }

  const questions = list(content.fields.questions).map(
    (v) => v.mapValue!.fields!,
  );
  const answers = key.fields.answers.mapValue!.fields!;

  if (request.method === "GET") {
    return Response.json(
      questions.map((q) => ({
        id: q.id.stringValue,
        text: q.text.stringValue,
        type: q.type.stringValue,
        options: list(q.options).map((o) => ({
          id: o.mapValue!.fields!.id.stringValue,
          text: o.mapValue!.fields!.text.stringValue,
        })),
        correct: strings(answers[q.id.stringValue!]),
      })),
    );
  }

  const body = (await request.json().catch(() => null)) as {
    questionId?: unknown;
    correct?: unknown;
  } | null;
  const question = questions.find(
    (q) => q.id.stringValue === String(body?.questionId),
  );
  const correct = Array.isArray(body?.correct)
    ? [...new Set(body.correct.map(String))]
    : [];
  const allowed = list(question?.options).map(
    (o) => o.mapValue!.fields!.id.stringValue,
  );
  if (
    !question ||
    !correct.length ||
    !correct.every((id) => allowed.includes(id))
  ) {
    return fail("To'g'ri javobni belgilang");
  }
  if (question.type.stringValue === "single" && correct.length !== 1) {
    return fail("Bitta to'g'ri javob belgilang");
  }

  const questionId = question.id.stringValue!;
  const before = strings(answers[questionId]);
  answers[questionId] = array(correct);

  async function query(collectionId: string) {
    const response = await firestore(env, "runQuery", {
      structuredQuery: {
        from: [{ collectionId }],
        where: {
          fieldFilter: {
            field: { fieldPath: "testId" },
            op: "EQUAL",
            value: { stringValue: testId },
          },
        },
      },
    });
    if (!response.ok) throw new Error("Firestore o'qilmadi");
    const result = (await response.json()) as { document?: Doc }[];
    return result.flatMap(({ document }) => (document ? [document] : []));
  }

  const attempts = [
    ...(await query("attempts")),
    ...(await query("attemptHistory")),
  ];
  const submitted = attempts.filter(
    (a) => a.fields.status.stringValue === "submitted",
  );

  const writes: unknown[] = [
    {
      update: {
        name: key.name,
        fields: { answers: { mapValue: { fields: answers } } },
      },
      updateMask: { fieldPaths: ["answers"] },
      currentDocument: { updateTime: key.updateTime },
    },
    {
      update: {
        name: `${root}/auditLog/${crypto.randomUUID()}`,
        fields: {
          action: { stringValue: "changeKey" },
          teacherId: { stringValue: teacherId },
          testId: { stringValue: testId },
          questionId: { stringValue: questionId },
          before: array(before),
          after: array(correct),
          at: { timestampValue: new Date().toISOString() },
        },
      },
    },
    ...submitted.map((attempt) => {
      const given = attempt.fields.answers?.mapValue?.fields ?? {};
      const score = list(attempt.fields.order).filter((item) => {
        const id = item.mapValue!.fields!.id.stringValue!;
        const right = strings(answers[id]);
        const chosen = strings(given[id]);
        return (
          right.length === chosen.length &&
          right.every((r) => chosen.includes(r))
        );
      }).length;
      return {
        update: {
          name: attempt.name,
          fields: { score: { integerValue: String(score) } },
        },
        updateMask: { fieldPaths: ["score"] },
        currentDocument: { exists: true },
      };
    }),
  ];

  // Bitta so'rovga ko'pi bilan 500 ta yozuv sig'adi
  for (let i = 0; i < writes.length; i += 500) {
    const saved = await firestore(env, "commit", {
      writes: writes.slice(i, i + 500),
    });
    if (!saved.ok) return fail("Saqlanmadi, qayta urinib ko'ring", 500);
  }

  return Response.json({ regraded: submitted.length });
}
