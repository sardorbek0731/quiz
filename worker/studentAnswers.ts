import { matchesAttempt, staleAttempt } from "./attemptId";
import type { ServiceEnv } from "./google";
import { firestore } from "./groups";
import type { Env } from "./auth";
import {
  currentGrade,
  isCorrect,
  list,
  versionOf,
  type GradeFields as Fields,
  type GradeDoc as Doc,
  type GradeValue as Value,
} from "./grades";
const fail = (error: string, status = 400) =>
  Response.json({ error }, { status });
const strings = (value?: Value) => list(value).map((v) => v.stringValue!);

// Faqat urinishda saqlangan savol va variantlar tartibini ko‘rsatamiz.
export function reviewAnswers(
  content: Fields | undefined,
  key: Fields | undefined,
  attempt: Fields,
) {
  const questions = new Map(
    list(content?.questions).map((item) => {
      const q = item.mapValue?.fields;
      return [q?.id?.stringValue, q];
    }),
  );
  const answers = attempt.answers?.mapValue;
  const order = list(attempt.order);
  if (!order.length || !answers) return null;
  const result = [];
  for (const item of order) {
    const saved = item.mapValue?.fields;
    const id = saved?.id?.stringValue;
    const q = questions.get(id);
    if (!id || !q?.text?.stringValue || !saved) return null;
    const choices = new Map(
      list(q.options).map((option) => {
        const fields = option.mapValue?.fields;
        return [fields?.id?.stringValue, fields?.text?.stringValue];
      }),
    );
    const options = strings(saved.options).map((id) => ({
      id,
      text: choices.get(id),
    }));
    const chosen = strings(answers.fields?.[id]);
    const correct = strings(key?.answers?.mapValue?.fields?.[id]);
    if (
      !options.length ||
      options.length !== choices.size ||
      new Set(options.map((o) => o.id)).size !== options.length ||
      options.some((o) => !o.text) ||
      !correct.length ||
      [...chosen, ...correct].some((id) => !choices.has(id))
    )
      return null;
    result.push({
      id,
      text: q.text.stringValue,
      chosen,
      correct,
      options,
      state: !chosen.length
        ? "blank"
        : isCorrect(correct, chosen)
          ? "correct"
          : "wrong",
    });
  }
  return result;
}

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
    attempt?.testId?.stringValue !== testId ||
    attempt?.studentId?.stringValue !== studentId ||
    (attempt?.teacherId && attempt.teacherId.stringValue !== teacherId) ||
    !content ||
    !key ||
    !attempt
  ) {
    return fail("Urinish topilmadi", 404);
  }
  if (!matchesAttempt(request, attempt)) return staleAttempt();
  if (attempt.status.stringValue !== "submitted")
    return fail("Urinish hali yakunlanmagan");

  const grade = currentGrade(test, attempt);
  if (
    versionOf(key) !== versionOf(test) ||
    versionOf(grade) !== versionOf(test)
  )
    return fail("Baholar yangilandi. Natijalarni qayta oching.", 409);
  const answers = reviewAnswers(content, key, grade);
  return answers
    ? Response.json(answers)
    : fail("Javoblar to‘liq saqlanmagan", 409);
}
