import type { ServiceEnv } from "./google";
import { firestore } from "./groups";
import type { Env } from "./auth";
import { timingMode } from "./timing";
import { validTime } from "./draft";
import { analysisLocked, lockedMessage } from "./analysisPolicy";
import {
  usageGate,
  usageChange,
  newlyExposed,
  exposureMessage,
} from "./questionUsage";
import type { GradeDoc } from "./grades";
import { nextResultsRound, releasedBeforeReopening } from "./resultRelease";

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
  const found = await firestore(env, "batchGet", {
    documents: [`${root}/tests/${id}`, usageGate(root, teacherId)],
  });
  if (!found.ok) throw new Error("Firestore o'qilmadi");
  const rows = (await found.json()) as { found?: GradeDoc }[];
  const test = rows.find((r) => r.found?.name === root + "/tests/" + id)?.found;
  const gate = rows.find(
    (r) => r.found?.name === usageGate(root, teacherId),
  )?.found;
  if (test?.fields.teacherId.stringValue !== teacherId)
    return fail("Test topilmadi", 404);
  if (test.fields.status.stringValue !== "published")
    return fail("Test faol emas");

  const body = (await request.json().catch(() => null)) as {
    action?: unknown;
    closesAt?: unknown;
  } | null;
  const action = body?.action;
  const fields: typeof test.fields = {};
  if (action !== "cancel" && analysisLocked(test.fields))
    return fail(lockedMessage, 409);

  if (action === "close") {
    if (Date.parse(test.fields.closesAt.timestampValue!) <= Date.now()) {
      return fail("Test allaqachon yopilgan");
    }
    fields.closesAt = { timestampValue: new Date(Date.now()).toISOString() };
  } else if (action === "extend") {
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
      return fail("Qat'iy rejimda jadval test davomiyligidan qisqa bo'lmasin.");
    }
    const previousClose = test.fields.closesAt.timestampValue!;
    if (Date.parse(previousClose) <= Date.now()) {
      if (await newlyExposed(env, test)) return fail(exposureMessage, 409);
      fields.closedThrough = { timestampValue: previousClose };
      if (await releasedBeforeReopening(env, id, test.fields)) {
        fields.resultsRound = nextResultsRound(test.fields);
      }
    }
    fields.closesAt = { timestampValue: closesAt.toISOString() };
  } else if (action === "cancel") {
    fields.status = { stringValue: "cancelled" };
  } else {
    return fail("So'rov noto'g'ri");
  }

  // Qisqartirilgan jadvalda avval yozilgan shaxsiy muddat kech bo'lishi mumkin.
  const newClose = fields.closesAt?.timestampValue;
  const earlier =
    newClose &&
    timingMode(test.fields) === "fixed" &&
    Date.parse(newClose) < Date.parse(test.fields.closesAt.timestampValue!);
  const saved = await firestore(env, "commit", {
    writes: [
      ...(action === "extend"
        ? [
            {
              ...usageChange(root, teacherId),
              currentDocument: gate
                ? { updateTime: gate.updateTime }
                : { exists: false },
            },
          ]
        : []),
      {
        update: { name: test.name, fields },
        updateMask: { fieldPaths: Object.keys(fields) },
        currentDocument: { updateTime: test.updateTime },
      },
      ...(earlier
        ? [
            {
              update: {
                name: `${root}/gradingScans/${crypto.randomUUID()}`,
                fields: {
                  testId: { stringValue: id },
                  dueAt: { timestampValue: newClose },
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
            at: { timestampValue: new Date().toISOString() },
          },
        },
      },
    ],
  });
  if (saved.status === 409 || saved.status === 400)
    return fail("Test holati o‘zgardi. Sahifani yangilang.", 409);
  if (!saved.ok) return fail("Saqlanmadi, sahifani yangilang", 500);
  return Response.json({ ok: true });
}
