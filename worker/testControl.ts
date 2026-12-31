import type { ServiceEnv } from "./google";
import { firestore, scheduleChange } from "./groups";
import { orderedStudentRows } from "./members";
import { reviewCancel } from "./cancelReview";
import { archiveDecision } from "./testArchive";
import { scheduleRecord } from "./scheduleHistory";
import { reviewClose, type CloseRequest } from "./closeReview";
import type { Env } from "./auth";
import { fixedGradingTime } from "./timing";
import {
  reviewSchedule,
  scheduleChanged,
  type ScheduleRequest,
} from "./scheduleReview";
import { analysisLocked, lockedMessage } from "./analysisPolicy";
import { regradeBlock, regradePath } from "./regradeGuard";
import { usageGate, usageChange } from "./questionUsage";
import type { GradeDoc, GradeFields } from "./grades";
import {
  effectiveTest,
  testWrites,
  firstWriteTime,
  type Release,
} from "./releaseRounds";

const fail = (error: string, status = 400) =>
  Response.json({ error }, { status });

type Decision = {
  fields: GradeFields;
  audit: GradeFields;
  scanAt?: number;
  release?: Release;
  stats?: GradeFields;
  validUntil?: number;
  notifyGroup?: boolean;
};

export async function controlTest(
  request: Request,
  env: Env & ServiceEnv,
  teacherId: string,
) {
  const id = new URL(request.url).searchParams.get("id") ?? "";
  if (!/^[0-9a-f-]{36}$/.test(id)) return fail("Test topilmadi", 404);

  const root = `projects/${env.VITE_FIREBASE_PROJECT_ID}/databases/(default)/documents`;
  const body = (await request.json().catch(() => null)) as
    | (CloseRequest &
        ScheduleRequest & {
          action?: unknown;
          reason?: unknown;
        })
    | null;
  const action = body?.action;
  const scheduling =
    action === "extend" || action === "shorten" || action === "reopen";
  const closing = action === "close";
  const cancelling = action === "cancel";
  const moving = action === "archive" || action === "restore";
  if (!scheduling && !closing && !cancelling && !moving)
    return fail("So‘rov noto‘g‘ri");
  const writing = body?.preview !== true;
  const reason = scheduling || closing ? body?.reason : undefined;
  if (
    reason !== undefined &&
    (typeof reason !== "string" || reason.trim().length > 500)
  )
    return fail("Sabab ko‘pi bilan 500 ta belgidan iborat bo‘lsin.");
  if (moving && !writing) return fail("So‘rov noto‘g‘ri");
  const jobName = regradePath(root, id);
  const documents = [
    root + "/tests/" + id,
    ...(writing && action !== "restore"
      ? [root + "/attemptChanges/" + id]
      : []),
    ...((cancelling || action === "archive") && writing
      ? [root + "/permissionChanges/" + id]
      : []),
    ...(scheduling && writing ? [usageGate(root, teacherId)] : []),
    ...(scheduling || cancelling || action === "archive" ? [jobName] : []),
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
    if (!moving && test.fields.archive)
      return fail("Avval testni arxivdan qaytaring.", 409);
    if (!moving && test.fields.status.stringValue !== "published")
      return fail("Test faol emas");
    if (!moving && !cancelling && analysisLocked(test.fields))
      return fail(lockedMessage, 409);
    const readTime = testRow?.readTime;
    if (!readTime || !Number.isFinite(Date.parse(readTime)))
      return fail("Test holatini tekshirib bo‘lmadi.", 503);
    const scope = transaction ? { transaction } : { readTime };
    if (scheduling || action === "archive") {
      const block = regradeBlock(rows, jobName);
      if (block) return fail(block.error, block.status);
    }

    const job = rows.find((r) => r.found?.name === jobName)?.found;
    const decision: Response | Decision | null = await (
      moving
        ? archiveDecision(
            env,
            test,
            action,
            body?.revision,
            transaction!,
            Date.parse(readTime),
            job,
          )
        : scheduling
          ? reviewSchedule(env, test, action, body!, scope, readTime)
          : cancelling
            ? reviewCancel(env, test, body!, scope, job)
            : reviewClose(env, test, body!, scope)
    ).catch(() => null);
    if (!decision)
      return fail(
        moving
          ? "Arxiv holatini tekshirib bo‘lmadi. Qayta urinib ko‘ring."
          : scheduling
            ? "Jadvalni tekshirib bo‘lmadi. Qayta urinib ko‘ring."
            : cancelling
              ? "Bekor qilish oqibatlarini tekshirib bo‘lmadi. Qayta urinib ko‘ring."
              : "Faol urinishlarni tekshirib bo‘lmadi. Qayta urinib ko‘ring.",
        503,
      );
    if (decision instanceof Response) return decision;
    const { fields, audit, scanAt } = decision;
    const event = scheduleRecord(root, test, action, {
      ...audit,
      ...(closing && {
        previousClose: test.fields.closesAt,
        closesAt: fields.closesAt ?? test.fields.closesAt,
      }),
      ...(typeof reason === "string" &&
        reason.trim() && { reason: { stringValue: reason.trim() } }),
    });
    if (event instanceof Response) return event;
    fields.scheduleCount = event.count;
    const release: Release | undefined = decision.stats
      ? { cause: "afterAll", stats: decision.stats }
      : decision.release;

    const saved = await firestore(env, "commit", {
      transaction,
      writes: [
        ...testWrites(test, fields, release),
        ...(scheduling || closing || decision.notifyGroup
          ? [
              scheduleChange(
                `${root}/groups/${test.fields.groupId.stringValue}`,
              ),
            ]
          : []),
        ...(scheduling ? [usageChange(root, teacherId)] : []),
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
        event.write,
      ],
    });
    committed = saved.ok;
    if (saved.status === 409 || saved.status === 400)
      return fail("Test holati o‘zgardi. Sahifani yangilang.", 409);
    if (!saved.ok) return fail("Saqlanmadi, sahifani yangilang", 500);
    if (decision.validUntil !== undefined) {
      const updateTime = await firstWriteTime(saved);
      if (!updateTime || !Number.isFinite(Date.parse(updateTime)))
        return fail(
          "Jadval saqlanganini tekshirib bo‘lmadi. Ro‘yxatni yangilang.",
          503,
        );
      if (Date.parse(updateTime) >= decision.validUntil) {
        await restoreSchedule(env, test, fields, updateTime);
        return scheduleChanged();
      }
    }
    return Response.json({ ok: true });
  } finally {
    if (transaction && !committed)
      await firestore(env, "rollback", { transaction });
  }
}

// Kech saqlangan jadvalni effectiveTest allaqachon rad etadi.
// Tozalash uzilsa, keyingi yozuvchi ham avvalgi muddatni saqlaydi.
async function restoreSchedule(
  env: Env & ServiceEnv,
  test: GradeDoc,
  fields: GradeDoc["fields"],
  updateTime: string,
) {
  const updated = {
    ...test,
    updateTime,
    fields: { ...test.fields, ...fields },
  };
  const saved = await firestore(env, "commit", {
    writes: testWrites(updated, {}),
  }).catch(() => null);
  if (!saved?.ok && saved?.status !== 409)
    console.warn("Avvalgi muddat keyingi yozuvda saqlanadi.");
}
