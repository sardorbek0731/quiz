import type { ServiceEnv } from "./google";
import { firestore } from "./groups";
import type { Env } from "./auth";
import { resultWait, saveGrade } from "./resultRelease";
import {
  attemptChange,
  currentGrade,
  versionOf,
  list,
  type GradeDoc as Doc,
  type GradeFields as Fields,
} from "./grades";
import { attemptIdOf, matchesAttempt, staleAttempt } from "./attemptId";
import {
  answersClosed,
  attemptDeadline,
  initialDeadline,
  nextGradeAt,
  timingMode,
} from "./timing";

const fail = (error: string, status = 400) =>
  Response.json({ error }, { status });
const text = (value: string) => ({ stringValue: value });

// Eski "Boshlash" so'rovi keyinchalik berilgan ruxsatdan foydalana olmasin.
function isRetake(permission: Doc | undefined, now: number) {
  return now < Date.parse(permission?.fields.expiresAt?.timestampValue ?? "");
}
function startRevision(test: Doc, permission: Doc | undefined, now: number) {
  return [
    test.updateTime,
    permission?.updateTime ?? "first",
    isRetake(permission, now) ? "retake" : "normal",
  ].join("_");
}

async function createAttempt(
  env: Env & ServiceEnv,
  root: string,
  testId: string,
  uid: string,
  test: Doc,
  revision: string,
  fields: Fields,
) {
  const memberName = `${root}/groups/${test.fields.groupId.stringValue}/members/${uid}`;
  const permissionName = `${root}/permissions/${testId}_${uid}`;
  const response = await firestore(env, "batchGet", {
    documents: [test.name, memberName, permissionName],
    newTransaction: { readWrite: {} },
  });
  if (!response.ok) return fail("Testni boshlashda xatolik yuz berdi.", 503);
  const rows = (await response.json()) as {
    transaction?: string;
    found?: Doc;
  }[];
  const transaction = rows[0]?.transaction;
  if (!transaction) return fail("Testni boshlashda xatolik yuz berdi.", 503);
  let committed = false;
  try {
    const get = (name: string) =>
      rows.find((r) => r.found?.name === name)?.found;
    const current = get(test.name);
    if (
      !current ||
      get(memberName)?.fields.status?.stringValue !== "approved" ||
      startRevision(current, get(permissionName), Date.now()) !== revision
    )
      return staleAttempt();
    const result = await firestore(env, "commit", {
      transaction,
      writes: [
        {
          update: { name: `${root}/attempts/${testId}_${uid}`, fields },
          currentDocument: { exists: false },
        },
        attemptChange(root, testId),
      ],
    });
    committed = result.ok;
    if (!committed)
      return result.status === 409 || result.status === 400
        ? staleAttempt()
        : fail("Test boshlanmadi, qayta urinib ko‘ring.", 503);
  } finally {
    if (!committed) await firestore(env, "rollback", { transaction });
  }
}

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
    const [row] = (await response.json()) as { found?: Doc }[];
    return row.found;
  }

  const testDoc = await read(`tests/${testId}`);
  if (testDoc?.fields.status.stringValue !== "published")
    return fail("Test topilmadi", 404);
  const test = testDoc.fields;
  const member = await read(
    `groups/${test.groupId.stringValue}/members/${uid}`,
  );
  if (member?.fields.status.stringValue !== "approved")
    return fail("Test topilmadi", 404);

  const params = new URL(request.url).searchParams;
  if (params.has("result")) return finishAttempt(request, env, uid, "result");
  const preview = params.has("preview");
  const path = `attempts/${testId}_${uid}`;
  const existing = await read(path);
  let attempt = existing?.fields;
  if (preview && attempt)
    return Response.json({
      alreadyStarted: true,
      attemptId: attemptIdOf(attempt),
    });
  if (attempt && !matchesAttempt(request, attempt)) return staleAttempt();
  if (
    !attempt &&
    (params.has("sync") ||
      params.has("resume") ||
      request.headers.has("X-Attempt-Id"))
  )
    return staleAttempt();

  const content = preview
    ? undefined
    : (await read(`testContent/${testId}`))?.fields;
  if (!preview && !content) throw new Error("Test savollari topilmadi");
  const questions = list(content?.questions).map((v) => v.mapValue!.fields!);

  const device = request.headers.get("X-Device") ?? "";
  if (!attempt) {
    const permission = await read(`permissions/${testId}_${uid}`);
    const now = Date.now();
    const revision = startRevision(testDoc, permission, now);
    if (!preview && request.headers.get("X-Start-Revision") !== revision)
      return staleAttempt();
    const closesAt = Date.parse(test.closesAt.timestampValue!);
    const retake = isRetake(permission, now);
    if (!retake && now < Date.parse(test.opensAt.timestampValue!))
      return fail("Test hali ochilmagan");
    if (!retake && now >= closesAt) return fail("Test yopilgan");
    const mode = retake ? "full" : timingMode(test);
    const deadline = initialDeadline(test, mode, now);
    if (preview) {
      return Response.json({
        startRevision: revision,
        availableMs: deadline - now,
        timingMode: mode,
        closesAt: test.closesAt.timestampValue,
        retake,
      });
    }

    // Eski testlarda bitta sozlama ikkala tartibni ham boshqaradi.
    const legacy = test.shuffle?.booleanValue ?? true;
    const mixQuestions = test.shuffleQuestions?.booleanValue ?? legacy;
    const mixOptions = test.shuffleOptions?.booleanValue ?? legacy;
    const ordered = mixQuestions ? shuffled(questions) : questions;
    const order = ordered.map((q) => {
      const options = list(q.options);
      const optionIds = (mixOptions ? shuffled(options) : options).map(
        (o) => o.mapValue!.fields!.id,
      );
      return {
        mapValue: {
          fields: {
            id: q.id,
            options: { arrayValue: { values: optionIds } },
          },
        },
      };
    });

    const timing = {
      startedAt: { timestampValue: new Date(now).toISOString() },
      timingMode: text(mode),
      deadline: { timestampValue: new Date(deadline).toISOString() },
    };
    attempt = {
      attemptId: text(crypto.randomUUID()),
      deviceId: text(device),
      testId: text(testId),
      studentId: text(uid),
      teacherId: test.teacherId,
      ...timing,
      nextGradeAt: nextGradeAt(test, timing),
      status: text("active"),
      order: { arrayValue: { values: order } },
      answers: { mapValue: { fields: {} } },
    };
    const error = await createAttempt(
      env,
      root,
      testId,
      uid,
      testDoc,
      revision,
      attempt,
    );
    if (error) return error;
  }

  const attemptId = attemptIdOf(attempt);
  const remaining = attemptDeadline(test, attempt) - Date.now();
  if (attempt.status.stringValue !== "active" || remaining <= 0) {
    return finishAttempt(request, env, uid, "expired", attemptId);
  }

  // Oxirgi ochgan qurilma faol bo'ladi
  if (
    existing &&
    (attempt.deviceId?.stringValue !== device || !attempt.attemptId)
  ) {
    if (params.has("sync") && attempt.deviceId?.stringValue !== device) {
      return fail("Test boshqa qurilmada ochilgan", 409);
    }
    const moved = await firestore(env, "commit", {
      writes: [
        {
          update: {
            name: `${root}/${path}`,
            fields: { deviceId: text(device), attemptId: text(attemptId) },
          },
          updateMask: { fieldPaths: ["deviceId", "attemptId"] },
          currentDocument: { updateTime: existing.updateTime },
        },
      ],
    });
    if (!moved.ok)
      return moved.status === 409 || moved.status === 400
        ? staleAttempt()
        : fail("Testni ochib bo'lmadi", 500);
  }

  const byId = new Map(questions.map((q) => [q.id.stringValue!, q]));
  return Response.json({
    testId,
    attemptId,
    answers: Object.fromEntries(
      Object.entries(attempt.answers?.mapValue?.fields ?? {}).map(
        ([id, value]) => [id, list(value).map((v) => v.stringValue)],
      ),
    ),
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

export async function saveAnswer(
  request: Request,
  env: Env & ServiceEnv,
  uid: string,
) {
  const testId = new URL(request.url).searchParams.get("testId") ?? "";
  if (!/^[0-9a-f-]{36}$/.test(testId)) return fail("Test topilmadi", 404);

  const body = (await request.json().catch(() => null)) as {
    questionId?: unknown;
    optionIds?: unknown;
  } | null;
  const questionId = String(body?.questionId ?? "");
  const optionIds = Array.isArray(body?.optionIds)
    ? [...new Set(body.optionIds.map(String))]
    : null;

  const root = `projects/${env.VITE_FIREBASE_PROJECT_ID}/databases/(default)/documents`;
  const name = `${root}/attempts/${testId}_${uid}`;
  const testName = `${root}/tests/${testId}`;
  const response = await firestore(env, "batchGet", {
    documents: [name, testName],
  });
  if (!response.ok) throw new Error("Firestore o'qilmadi");
  const rows = (await response.json()) as {
    found?: { name: string; fields: Fields; updateTime: string };
  }[];
  const doc = rows.find((row) => row.found?.name === name)?.found;
  const test = rows.find((row) => row.found?.name === testName)?.found?.fields;
  if (test?.status.stringValue !== "published")
    return fail("Test topilmadi", 404);
  if (!doc || !matchesAttempt(request, doc.fields)) return staleAttempt();
  const attempt = doc.fields;

  if (
    attempt.status.stringValue !== "active" ||
    answersClosed(test, attempt, Date.now())
  ) {
    return fail("Vaqt tugagan, javob saqlanmadi", 410);
  }

  if (
    attempt.deviceId &&
    attempt.deviceId.stringValue !== request.headers.get("X-Device")
  ) {
    return fail("Test boshqa qurilmada ochilgan", 409);
  }

  const item = list(attempt.order).find(
    (v) => v.mapValue!.fields!.id.stringValue === questionId,
  );
  const allowed = list(item?.mapValue?.fields?.options).map(
    (v) => v.stringValue,
  );
  if (!item || !optionIds || !optionIds.every((id) => allowed.includes(id))) {
    return fail("Javob noto'g'ri");
  }

  const saved = await firestore(env, "commit", {
    writes: [
      {
        update: {
          name,
          fields: {
            answers: {
              mapValue: {
                fields: {
                  [questionId]: { arrayValue: { values: optionIds.map(text) } },
                },
              },
            },
          },
        },
        updateMask: { fieldPaths: [`answers.\`${questionId}\``] },
        currentDocument: { updateTime: doc.updateTime },
      },
    ],
  });
  if (!saved.ok) return fail("Javob saqlanmadi", 500);
  return Response.json({ ok: true });
}

export async function finishAttempt(
  request: Request,
  env: Env & ServiceEnv,
  uid: string,
  reason: "manual" | "expired" | "result" = "manual",
  expectedId = request.headers.get("X-Attempt-Id"),
) {
  const testId = new URL(request.url).searchParams.get("testId") ?? "";
  if (!/^[0-9a-f-]{36}$/.test(testId)) return fail("Test topilmadi", 404);

  const root = `projects/${env.VITE_FIREBASE_PROJECT_ID}/databases/(default)/documents`;
  async function readResult() {
    const pair = await firestore(env, "batchGet", {
      documents: [
        `${root}/attempts/${testId}_${uid}`,
        `${root}/tests/${testId}`,
      ],
    });
    if (!pair.ok) throw new Error("Natija o'qilmadi");
    const rows = (await pair.json()) as {
      found?: { name: string; fields: Fields; updateTime: string };
    }[];
    const attempt = rows.find(
      (r) => r.found?.name === `${root}/attempts/${testId}_${uid}`,
    )?.found;
    const testDoc = rows.find(
      (r) => r.found?.name === `${root}/tests/${testId}`,
    )?.found;
    return { attempt, testDoc };
  }
  const initial = await readResult();
  const attempt = initial.attempt;
  let testDoc = initial.testDoc;
  if (testDoc?.fields.status.stringValue !== "published")
    return fail("Urinish topilmadi", 404);
  if (!attempt || attemptIdOf(attempt.fields) !== expectedId)
    return staleAttempt();
  const test = testDoc.fields;

  let submitted = attempt.fields;

  if (attempt.fields.status.stringValue === "active") {
    const now = Date.now();
    const device = attempt.fields.deviceId?.stringValue;
    const expired = answersClosed(test, attempt.fields, now);
    if (!expired) {
      if (reason === "result")
        return fail("Urinish hali yakunlanmagan. Ro'yxatni yangilang.");
      if (device && device !== request.headers.get("X-Device"))
        return fail("Test boshqa qurilmada ochilgan", 409);
      if (now >= attemptDeadline(test, attempt.fields)) {
        if (
          reason === "expired" &&
          new URL(request.url).searchParams.has("sync")
        )
          return Response.json({ remaining: 0, attemptId: expectedId });
        return fail(
          "Oxirgi javoblar saqlanmoqda. Birozdan so'ng qayta tekshiring.",
          425,
        );
      }
      if (reason === "expired")
        return fail("Urinish muddati yangilandi. Davom eting.");
    }

    const saved = await saveGrade(
      env,
      testDoc,
      attempt,
      expired ? undefined : now,
    );
    if (saved) submitted = saved;
    else {
      // Boshqa so'rov aynan shu urinishni baholab ulgurgan bo'lishi mumkin.
      const latest = await readResult();
      const current = latest.attempt;
      if (!current || attemptIdOf(current.fields) !== expectedId)
        return staleAttempt();
      if (current.fields.status.stringValue !== "submitted")
        return fail("Yakunlanmadi, qayta urinib ko'ring", 503);
      submitted = current.fields;
      testDoc = latest.testDoc;
      if (testDoc?.fields.status.stringValue !== "published")
        return fail("Test topilmadi", 404);
    }
  }

  submitted = currentGrade(testDoc.fields, submitted);
  if (
    versionOf(submitted) !== versionOf(testDoc.fields) ||
    submitted.status.stringValue !== "submitted" ||
    !submitted.score?.integerValue
  )
    return fail("Natija tayyor emas", 503);
  const waitingFor = await resultWait(env, testId, testDoc, submitted);
  const correction = submitted.correction?.mapValue?.fields;
  return Response.json({
    finished: true,
    testId,
    attemptId: expectedId,
    title: test.title.stringValue,
    total: Number(
      submitted.total?.integerValue ?? list(attempt.fields.order).length,
    ),
    score: waitingFor ? null : Number(submitted.score.integerValue),
    ...(!waitingFor && { keyVersion: versionOf(submitted) }),
    ...(!waitingFor &&
      correction && {
        correction: {
          before: Number(correction.before.integerValue),
          after: Number(correction.after.integerValue),
          reason: correction.reason.stringValue,
          version: versionOf(correction),
        },
      }),
    waitingFor,
  });
}
