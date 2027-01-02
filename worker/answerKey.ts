import { hasVisibleText } from "../src/shared/identity.ts";
import { keyPolicy } from "../src/shared/keyPolicy.ts";
import type { ServiceEnv } from "./google";
import { firestore, queryRows } from "./groups";
import type { Env } from "./auth";
import { list, versionOf } from "./grades";
import { gradingKey } from "./evaluation";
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
  const questions = gradingKey(test.fields, key.fields, content.fields);
  const reason = blocked(test.fields);
  if (request.method === "GET") {
    if (!questions) return fail("Javoblar kalitini tekshirib bo‘lmadi.", 409);
    const readHistory = async () => {
      const history = await firestore(env, "runQuery", {
        readTime: state.readTime,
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
      const rows = await queryRows(history);
      const active = test.fields.gradeSet?.stringValue;
      if (
        active &&
        !rows.some(
          ({ document: d }) =>
            d?.fields.jobId?.stringValue === active &&
            d.fields.status?.stringValue === "done" &&
            versionOf(d.fields) === versionOf(key.fields),
        )
      )
        throw new Error("Faol kalit tarixi topilmadi");
      return rows
        .flatMap(({ document }) => {
          const fields = document?.fields;
          if (!document) return [];
          if (
            fields?.action?.stringValue !== "changeKey" ||
            fields.testId?.stringValue !== testId ||
            (fields.teacherId && fields.teacherId.stringValue !== teacherId) ||
            !fields.at?.timestampValue
          )
            throw new Error("Kalit tarixi mos emas");
          return [
            {
              questionId: fields.questionId.stringValue,
              copies: list(fields.copies).map((v) => v.stringValue),
              before: list(fields.before).map((v) => v.stringValue),
              after: list(fields.after).map((v) => v.stringValue),
              reason: fields.reason?.stringValue,
              at: fields.at.timestampValue!,
              finishedAt: fields.finishedAt?.timestampValue,
              version: fields.keyVersion ? versionOf(fields) : null,
              status: fields.status?.stringValue ?? "legacy",
              count: fields.report?.mapValue?.fields?.total?.integerValue,
            },
          ];
        })
        .sort((a, b) => b.at.localeCompare(a.at));
    };
    const changes = await readHistory().catch(() => null);
    return Response.json({
      version: versionOf(key.fields),
      revision: key.updateTime,
      blocked: reason,
      ...(test.fields.archive && { archived: true }),
      ...(test.fields.status?.stringValue === "cancelled" && {
        cancelled: true,
      }),
      history: changes ?? [],
      ...(!changes && { historyUnavailable: true }),
      job: job && describeJob(job),
      questions: Array.from(questions, ([id, q]) => ({
        id,
        text: q.text,
        type: q.type,
        options: Array.from(q.options, ([id, text]) => ({ id, text })),
        correct: q.correct,
      })),
    });
  }
  if (request.method !== "POST") return fail("Ruxsat etilmagan amal", 405);
  if (test.fields.archive) return fail("Avval testni arxivdan qaytaring.", 409);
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
  if (!questions && body?.action !== "advance")
    return fail("Javoblar kalitini tekshirib bo‘lmadi.", 409);
  if (body?.action === "advance" || body?.action === "confirm") {
    if (!job || job.id !== body.jobId || job.teacherId !== teacherId)
      return fail("Hisobot eskirgan. Kalitni yangilang.", 409);
    const error =
      body.action === "advance"
        ? await advance(env, state, job)
        : await confirm(env, state, job, body.revision);
    if (error instanceof Response) return error;
    return error ? fail(error, 409) : Response.json(describeJob(job));
  }
  if (body?.action !== "preview")
    return fail("Avval o‘zgarish ta’sirini tekshiring.");
  if (reason) return fail(reason, 409);
  if (job?.phase === "running")
    return fail("Qayta hisoblash tugashini kuting.", 409);
  if (body.revision !== key.updateTime)
    return fail("Kalit o‘zgardi. Uni qayta oching.", 409);
  const questionId = typeof body.questionId === "string" ? body.questionId : "";
  const question = questions?.get(questionId);
  const correct = body.correct;
  if (
    !question ||
    !Array.isArray(correct) ||
    !correct.length ||
    correct.length !== new Set(correct).size ||
    !correct.every((id) => typeof id === "string" && question.options.has(id))
  )
    return fail("To‘g‘ri javobni belgilang.");
  const explanation = typeof body.reason === "string" ? body.reason.trim() : "";
  if (!hasVisibleText(explanation) || explanation.length > 500)
    return fail("Tuzatish sababini kiriting (500 belgigacha).");
  const preview = newPreview(
    state,
    testId,
    teacherId,
    questionId,
    correct,
    explanation,
  );
  if (
    preview.before.length === correct.length &&
    preview.before.every((id) => correct.includes(id))
  )
    return fail("Kalit o‘zgarmagan.");
  const policy = keyPolicy(
    question.type,
    correct.length,
    question.options.size,
  );
  if (policy === "invalid") return fail("Bitta to‘g‘ri javobni belgilang.");
  if ((policy === "one" || policy === "all") && body.confirmException !== true)
    return fail(
      "Bitta yoki barcha variantlar to‘g‘ri ekanini alohida tasdiqlang.",
    );
  const error = await advance(env, state, preview);
  if (error instanceof Response) return error;
  return error ? fail(error, 409) : Response.json(describeJob(preview));
}
