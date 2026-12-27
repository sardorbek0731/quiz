import { matchesAttempt, staleAttempt } from "./attemptId";
import type { ServiceEnv } from "./google";
import { firestore } from "./groups";
import type { Env } from "./auth";

type Value = {
  stringValue?: string;
  arrayValue?: { values?: Value[] };
  mapValue?: { fields?: Record<string, Value> };
};
type Doc = { name: string; fields: Record<string, Value> };

const fail = (error: string, status = 400) =>
  Response.json({ error }, { status });
const list = (value?: Value) => value?.arrayValue?.values ?? [];
const strings = (value?: Value) => list(value).map((v) => v.stringValue!);

export async function studentAnswers(
  request: Request,
  env: Env & ServiceEnv,
  teacherId: string,
) {
  const params = new URL(request.url).searchParams;
  const testId = params.get("testId") ?? "";
  const studentId = params.get("studentId") ?? "";
  if (
    !/^[0-9a-f-]{36}$/.test(testId) ||
    !/^[A-Za-z0-9]{1,128}$/.test(studentId)
  ) {
    return fail("Urinish topilmadi", 404);
  }

  const root = `projects/${env.VITE_FIREBASE_PROJECT_ID}/databases/(default)/documents`;
  const paths = [
    `tests/${testId}`,
    `testContent/${testId}`,
    `testKeys/${testId}`,
    `attempts/${testId}_${studentId}`,
  ];
  const response = await firestore(env, "batchGet", {
    documents: paths.map((path) => `${root}/${path}`),
  });
  if (!response.ok) throw new Error("Firestore o'qilmadi");
  const rows = (await response.json()) as { found?: Doc }[];
  const docs = new Map(
    rows.flatMap(({ found }) =>
      found ? [[found.name, found.fields] as const] : [],
    ),
  );
  const [test, content, key, attempt] = paths.map((path) =>
    docs.get(`${root}/${path}`),
  );

  if (
    test?.teacherId.stringValue !== teacherId ||
    !content ||
    !key ||
    !attempt
  ) {
    return fail("Urinish topilmadi", 404);
  }
  if (!matchesAttempt(request, attempt)) return staleAttempt();
  if (attempt.status.stringValue !== "submitted")
    return fail("Urinish hali yakunlanmagan");

  const answers = attempt.answers?.mapValue?.fields ?? {};
  const keys = key.answers.mapValue?.fields ?? {};

  return Response.json(
    list(content.questions).map((item) => {
      const q = item.mapValue!.fields!;
      const id = q.id.stringValue!;
      return {
        id,
        text: q.text.stringValue,
        chosen: strings(answers[id]),
        correct: strings(keys[id]),
        options: list(q.options).map((o) => ({
          id: o.mapValue!.fields!.id.stringValue,
          text: o.mapValue!.fields!.text.stringValue,
        })),
      };
    }),
  );
}
