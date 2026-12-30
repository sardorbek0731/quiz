import type { ServiceEnv } from "./google";
import { firestore } from "./groups";
import { orderedStudentRows } from "./members";
import { reviewCancel } from "./cancelReview";
import { reviewClose, type CloseRequest } from "./closeReview";
import type { Env } from "./auth";
import { fixedGradingTime, reopeningFields, timingMode } from "./timing";
import { validTime } from "./draft";
import { analysisLocked, lockedMessage } from "./analysisPolicy";
import { regradeBlock, regradePath } from "./regradeGuard";
import { usageGate, usageChange, exposureError } from "./questionUsage";
import type { GradeDoc } from "./grades";
import { preserveRound, retryRelease } from "./resultRelease";
import {
  effectiveTest,
  testWrites,
  snapshotTime,
  firstWriteTime,
  nextResultsRound,
  releaseStats,
  type Release,
} from "./releaseRounds";

const fail = (error: string, status = 400) =>
  Response.json({ error }, { status });

export async function controlTest(
  request: Request,
  env: Env & ServiceEnv,
  teacherId: string,
) {
  const id = new URL(request.url).searchParams.get("id") ?? "";
  if (!/^[0-9a-f-]{36}$/.test(id)) return fail("Test topilmadi", 404);

  const root = `projects/${env.VITE_FIREBASE_PROJECT_ID}/databases/(default)/documents`;
  const body = (await request.json().catch(() => null)) as
    | (CloseRequest & {
        action?: unknown;
        closesAt?: unknown;
        reason?: unknown;
      })
    | null;
  const action = body?.action;
  const extending = action === "extend";
  const closing = action === "close";
  const cancelling = action === "cancel";
  const writing =
    extending || ((closing || cancelling) && body?.preview !== true);
  const jobName = regradePath(root, id);
  const documents = [
    root + "/tests/" + id,
    ...(writing ? [root + "/attemptChanges/" + id] : []),
    ...(cancelling && writing ? [root + "/permissionChanges/" + id] : []),
    ...(extending ? [usageGate(root, teacherId)] : []),
    ...(extending || cancelling ? [jobName] : []),
  ];
  const found = await firestore(env, "batchGet", {
    documents,
    ...(writing && { newTransaction: { readWrite: {} } }),
  });
  if (!found.ok) return fail("Test holatini tekshirib bo‘lmadi.", 503);
  const rows = (await found.json().catch(() => null)) as {
    found?: GradeDoc;
    transaction?: string;
    readTime?: string;
  }[];
  const transaction = rows?.[0]?.transaction;
  if (writing && !transaction)
    return fail("Test holatini tekshirib bo‘lmadi.", 503);
  let committed = false;
  try {
    if (!Array.isArray(rows) || !orderedStudentRows(documents, rows))
      return fail("Test holatini tekshirib bo‘lmadi.", 503);
    const testRow = rows.find((r) => r.found?.name === root + "/tests/" + id);
    const test = effectiveTest(testRow?.found);
    if (test?.fields.teacherId.stringValue !== teacherId)
      return fail("Test topilmadi", 404);
    if (test.fields.status.stringValue !== "published")
      return fail("Test faol emas");
    const fields: typeof test.fields = {};
    let scanAt: number | undefined;
    let audit: typeof test.fields = {};
    let release: Release | undefined;
    if (action !== "cancel" && analysisLocked(test.fields))
      return fail(lockedMessage, 409);

    if (closing || cancelling) {
      const scope = transaction
        ? { transaction }
        : testRow?.readTime
          ? { readTime: testRow.readTime }
          : undefined;
      if (!scope) return fail("Test holatini tekshirib bo‘lmadi.", 503);
      const decision = await (
        cancelling
          ? reviewCancel(
              env,
              test,
              body!,
              scope,
              rows.find((r) => r.found?.name === jobName)?.found,
            )
          : reviewClose(env, test, body!, scope)
      ).catch(() => null);
      if (!decision)
        return fail(
          cancelling
            ? "Bekor qilish oqibatlarini tekshirib bo‘lmadi. Qayta urinib ko‘ring."
            : "Faol urinishlarni tekshirib bo‘lmadi. Qayta urinib ko‘ring.",
          503,
        );
      if (decision instanceof Response) return decision;
      Object.assign(fields, decision.fields);
      if ("scanAt" in decision) scanAt = decision.scanAt;
      if ("stats" in decision && decision.stats)
        release = { cause: "afterAll", stats: decision.stats };
      audit = decision.audit;
    } else if (action === "extend") {
      const block = regradeBlock(rows, jobName);
      if (block) return fail(block.error, block.status);
      if (typeof body?.closesAt !== "string" || !validTime(body.closesAt))
        return fail("Yopilish vaqti noto'g'ri");
      const closesAt = new Date(body.closesAt);
      const opensAt = Date.parse(test.fields.opensAt.timestampValue!);
      if (!(closesAt.getTime() > Math.max(Date.now(), opensAt))) {
        return fail("Yangi vaqt hozirgi va ochilish vaqtidan keyin bo'lsin");
      }
      if (
        timingMode(test.fields) === "fixed" &&
        closesAt.getTime() - opensAt <
          Number(test.fields.duration.integerValue) * 60_000
      ) {
        return fail(
          "Qat'iy rejimda jadval test davomiyligidan qisqa bo'lmasin.",
        );
      }
      const previousClose = test.fields.closesAt.timestampValue!;
      const reopening =
        Date.parse(previousClose) <= snapshotTime(testRow?.readTime);
      if (reopening) {
        const blocked = await exposureError(env, test, transaction);
        if (blocked) return blocked;
      }
      if (closesAt.getTime() > Date.parse(previousClose)) {
        const stats = releaseStats(test.fields);
        const eligible = await preserveRound(
          env,
          id,
          test.fields,
          transaction!,
          stats.include,
        );
        if (eligible === "retry") return fail(retryRelease, 503);
        if (reopening) {
          Object.assign(
            fields,
            reopeningFields(test.fields, test.fields.closesAt),
          );
          if (eligible) release = { cause: "reopen", stats: stats.data };
        } else {
          fields.scheduleBoundary = {
            mapValue: {
              fields: {
                closesAt: { timestampValue: previousClose },
                ...(eligible && { nextRound: nextResultsRound(test.fields) }),
                ...(stats.data.count && {
                  releaseStats: { mapValue: { fields: stats.data } },
                }),
              },
            },
          };
        }
      }
      fields.closesAt = { timestampValue: closesAt.toISOString() };
    } else {
      return fail("So'rov noto'g'ri");
    }

    // Qisqartirilgan jadvalda avval yozilgan shaxsiy muddat kech bo'lishi mumkin.
    const newClose = fields.closesAt?.timestampValue;
    if (
      extending &&
      newClose &&
      timingMode(test.fields) === "fixed" &&
      Date.parse(newClose) < Date.parse(test.fields.closesAt.timestampValue!)
    )
      scanAt = Date.parse(newClose);
    const saved = await firestore(env, "commit", {
      transaction,
      writes: [
        ...testWrites(test, fields, release),
        ...(extending ? [usageChange(root, teacherId)] : []),
        ...(scanAt !== undefined
          ? [
              {
                update: {
                  name: `${root}/gradingScans/${crypto.randomUUID()}`,
                  fields: {
                    testId: { stringValue: id },
                    dueAt: {
                      timestampValue: new Date(
                        fixedGradingTime(scanAt),
                      ).toISOString(),
                    },
                  },
                },
              },
            ]
          : []),
        {
          update: {
            name: `${root}/auditLog/${crypto.randomUUID()}`,
            fields: {
              action: { stringValue: `test:${action}` },
              teacherId: { stringValue: teacherId },
              testId: { stringValue: id },
              at: { timestampValue: new Date(Date.now()).toISOString() },
              ...audit,
            },
          },
        },
      ],
    });
    committed = saved.ok;
    if (saved.status === 409 || saved.status === 400)
      return fail("Test holati o‘zgardi. Sahifani yangilang.", 409);
    if (!saved.ok) return fail("Saqlanmadi, sahifani yangilang", 500);
    if (fields.scheduleBoundary) await settleBoundary(env, test, fields, saved);
    return Response.json({ ok: true });
  } finally {
    if (transaction && !committed)
      await firestore(env, "rollback", { transaction });
  }
}

// Chegara birinchi yozuvdayoq saqlangan. Muddat so‘rov davomida tugagan
// bo‘lsa, uni darhol jurnalga ko‘chiramiz. To‘qnashuvda keyingi yozuvchi
// shu ishni bajaradi, uzilishda esa o‘qishlar saqlangan chegaraga tayanadi.
async function settleBoundary(
  env: Env & ServiceEnv,
  test: GradeDoc,
  fields: GradeDoc["fields"],
  saved: Response,
) {
  try {
    const updateTime = await firstWriteTime(saved);
    if (
      !updateTime ||
      Date.parse(updateTime) < Date.parse(test.fields.closesAt.timestampValue!)
    )
      return;
    const updated = {
      ...test,
      updateTime,
      fields: { ...test.fields, ...fields },
    };
    const settled = await firestore(env, "commit", {
      writes: testWrites(updated, {}),
    });
    if (settled.ok || settled.status === 409) return;
  } catch {
    // Asosiy jadval muvaffaqiyatli saqlangan.
  }
  console.warn("Testning yopilish chegarasi keyingi yozuvda mustahkamlanadi.");
}
