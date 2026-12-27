import type { ServiceEnv } from "./google";
import { firestore } from "./groups";
import type { Env } from "./auth";
import { list, versionOf, type GradeDoc } from "./grades";
import {
  advance,
  blocked,
  confirm,
  describeJob,
  loadState,
  newPreview,
} from "./regrading";

const fail = (error: string, status = 400) =>
  Response.json({ error }, { status });

export async function handleKey(
  request: Request,
  env: Env & ServiceEnv,
  teacherId: string,
) {
  const testId = new URL(request.url).searchParams.get("testId") ?? "";
  if (!/^[0-9a-f-]{36}$/.test(testId)) return fail("Test topilmadi", 404);
  const state = await loadState(env, testId);
  if (!state || state.test.fields.teacherId.stringValue !== teacherId)
    return fail("Test topilmadi", 404);
  const { test, content, key, job } = state;
  const answers = key.fields.answers?.mapValue?.fields;
  if (!answers || versionOf(test.fields) !== versionOf(key.fields))
    return fail("Javoblar kalitini tekshirib bo‘lmadi.", 409);
  const questions = list(content.fields.questions).map(
    (q) => q.mapValue!.fields!,
  );
  const reason = blocked(test.fields);
  if (request.method === "GET") {
    const history = await firestore(env, "runQuery", {
      structuredQuery: {
        from: [{ collectionId: "auditLog" }],
        where: {
          compositeFilter: {
            op: "AND",
            filters: [
              {
                fieldFilter: {
                  field: { fieldPath: "testId" },
                  op: "EQUAL",
                  value: { stringValue: testId },
                },
              },
              {
                fieldFilter: {
                  field: { fieldPath: "action" },
                  op: "EQUAL",
                  value: { stringValue: "changeKey" },
                },
              },
            ],
          },
        },
      },
    });
    if (!history.ok) throw new Error("Kalit tarixi olinmadi");
    const rows = (await history.json()) as { document?: GradeDoc }[];
    const changes = rows
      .flatMap(({ document }) => {
        const fields = document?.fields;
        if (fields?.action?.stringValue !== "changeKey") return [];
        return [
          {
            questionId: fields.questionId.stringValue,
            before: list(fields.before).map((v) => v.stringValue),
            after: list(fields.after).map((v) => v.stringValue),
            reason: fields.reason?.stringValue,
            at: fields.at.timestampValue!,
            version: fields.keyVersion ? versionOf(fields) : null,
            status: fields.status?.stringValue ?? "legacy",
            count: fields.report?.mapValue?.fields?.total?.integerValue,
          },
        ];
      })
      .sort((a, b) => b.at.localeCompare(a.at));
    return Response.json({
      version: versionOf(key.fields),
      revision: key.updateTime,
      blocked: reason,
      history: changes,
      job: job && describeJob(job),
      questions: questions.map((q) => ({
        id: q.id.stringValue,
        text: q.text.stringValue,
        type: q.type.stringValue,
        options: list(q.options).map((o) => ({
          id: o.mapValue!.fields!.id.stringValue,
          text: o.mapValue!.fields!.text.stringValue,
        })),
        correct: list(answers[q.id.stringValue!]).map((v) => v.stringValue),
      })),
    });
  }
  if (request.method !== "POST") return fail("Ruxsat etilmagan amal", 405);
  const body = (await request.json().catch(() => null)) as Record<
    string,
    unknown
  > | null;
  if (body?.action === "cancel") {
    if (
      !job ||
      job.id !== body.jobId ||
      !state.saved ||
      !["previewing", "ready"].includes(job.phase)
    )
      return fail("Hisobot eskirgan. Kalitni yangilang.", 409);
    const result = await firestore(env, "commit", {
      writes: [
        {
          delete: state.saved.name,
          currentDocument: { updateTime: state.saved.updateTime },
        },
      ],
    });
    return result.ok
      ? Response.json({ cancelled: true })
      : fail("Hisobot o‘zgardi. Kalitni yangilang.", 409);
  }
  if (body?.action === "advance" || body?.action === "confirm") {
    if (!job || job.id !== body.jobId || job.teacherId !== teacherId)
      return fail("Hisobot eskirgan. Kalitni yangilang.", 409);
    const error =
      body.action === "advance"
        ? await advance(env, state, job)
        : await confirm(env, state, job, body.revision);
    return error ? fail(error, 409) : Response.json(describeJob(job));
  }
  if (body?.action !== "preview")
    return fail("Avval o‘zgarish ta’sirini tekshiring.");
  if (reason) return fail(reason, 409);
  if (job?.phase === "running")
    return fail("Qayta hisoblash tugashini kuting.", 409);
  if (body.revision !== key.updateTime)
    return fail("Kalit o‘zgardi. Uni qayta oching.", 409);
  const question = questions.find((q) => q.id.stringValue === body.questionId);
  const correct = body.correct;
  if (
    !question ||
    !Array.isArray(correct) ||
    !correct.length ||
    correct.length !== new Set(correct).size ||
    !correct.every(
      (id) =>
        typeof id === "string" &&
        list(question.options).some(
          (o) => o.mapValue?.fields?.id?.stringValue === id,
        ),
    ) ||
    (question.type.stringValue === "single" && correct.length !== 1)
  )
    return fail("To‘g‘ri javobni belgilang.");
  const explanation = typeof body.reason === "string" ? body.reason.trim() : "";
  if (!explanation || explanation.length > 500)
    return fail("Tuzatish sababini kiriting (500 belgigacha).");
  const preview = newPreview(
    state,
    testId,
    teacherId,
    question.id.stringValue!,
    correct,
    explanation,
  );
  if (
    preview.before.length === correct.length &&
    preview.before.every((id) => correct.includes(id))
  )
    return fail("Kalit o‘zgarmagan.");
  const error = await advance(env, state, preview);
  return error ? fail(error, 409) : Response.json(describeJob(preview));
}
