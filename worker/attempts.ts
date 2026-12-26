import type { ServiceEnv } from "./google";
import { firestore } from "./groups";
import type { Env } from "./auth";
import {
  answersClosed,
  attemptDeadline,
  initialDeadline,
  timingMode,
} from "./timing";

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

  const params = new URL(request.url).searchParams;
  const preview = params.has("preview");
  const path = `attempts/${testId}_${uid}`;
  let attempt = await read(path);
  if (preview && attempt) return Response.json({ alreadyStarted: true });
  if (!attempt && params.has("sync")) return fail("Urinish topilmadi", 404);
  if (!attempt && params.has("resume"))
    return fail("Test holati o'zgardi. Ro'yxatni tekshiring.");

  const content = preview ? undefined : await read(`testContent/${testId}`);
  if (!preview && !content) throw new Error("Test savollari topilmadi");
  const questions = list(content?.questions).map((v) => v.mapValue!.fields!);

  if (!attempt) {
    const permission = await read(`permissions/${testId}_${uid}`);
    const now = Date.now();
    const closesAt = Date.parse(test.closesAt.timestampValue!);
    const retake =
      now < Date.parse(permission?.expiresAt?.timestampValue ?? "");
    if (!retake && now < Date.parse(test.opensAt.timestampValue!))
      return fail("Test hali ochilmagan");
    if (!retake && now >= closesAt) return fail("Test yopilgan");
    const mode = retake ? "full" : timingMode(test);
    const deadline = initialDeadline(test, mode, now);
    if (preview) {
      return Response.json({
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
              timingMode: text(mode),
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

  const remaining = attemptDeadline(test, attempt) - Date.now();
  if (attempt.status.stringValue !== "active" || remaining <= 0) {
    return finishAttempt(request, env, uid, "expired");
  }

  // Oxirgi ochgan qurilma faol bo'ladi
  const device = request.headers.get("X-Device") ?? "";
  if (attempt.deviceId?.stringValue !== device) {
    if (params.has("sync")) {
      return fail("Test boshqa qurilmada ochilgan", 409);
    }
    const moved = await firestore(env, "commit", {
      writes: [
        {
          update: {
            name: `${root}/${path}`,
            fields: { deviceId: text(device) },
          },
          updateMask: { fieldPaths: ["deviceId"] },
          currentDocument: { exists: true },
        },
      ],
    });
    if (!moved.ok) return fail("Testni ochib bo'lmadi", 500);
  }

  const byId = new Map(questions.map((q) => [q.id.stringValue!, q]));
  return Response.json({
    testId,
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
  if (!doc) return fail("Urinish topilmadi", 404);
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
  reason: "manual" | "expired" = "manual",
) {
  const testId = new URL(request.url).searchParams.get("testId") ?? "";
  if (!/^[0-9a-f-]{36}$/.test(testId)) return fail("Test topilmadi", 404);

  const root = `projects/${env.VITE_FIREBASE_PROJECT_ID}/databases/(default)/documents`;
  async function read(path: string) {
    const response = await firestore(env, "batchGet", {
      documents: [`${root}/${path}`],
    });
    if (!response.ok) throw new Error("Firestore o'qilmadi");
    const [row] = (await response.json()) as {
      found?: { name: string; fields: Fields; updateTime: string };
    }[];
    return row.found;
  }

  const attempt = await read(`attempts/${testId}_${uid}`);
  const test = (await read(`tests/${testId}`))?.fields;
  if (!attempt || !test) return fail("Urinish topilmadi", 404);

  const total = list(attempt.fields.order).length;
  let score = Number(attempt.fields.score?.integerValue ?? 0);

  if (attempt.fields.status.stringValue === "active") {
    const device = attempt.fields.deviceId?.stringValue;
    const expired = Date.now() >= attemptDeadline(test, attempt.fields);
    if (reason === "expired" && !expired) {
      return fail("Urinish muddati yangilandi. Davom eting.");
    }
    if (!expired && device && device !== request.headers.get("X-Device")) {
      return fail("Test boshqa qurilmada ochilgan", 409);
    }

    const keys = (await read(`testKeys/${testId}`))?.fields.answers.mapValue
      ?.fields;
    if (!keys) throw new Error("Test kaliti topilmadi");
    const answers = attempt.fields.answers?.mapValue?.fields ?? {};

    // Hammasi yoki hech narsa
    score = list(attempt.fields.order).filter((item) => {
      const id = item.mapValue!.fields!.id.stringValue!;
      const correct = list(keys[id]).map((v) => v.stringValue);
      const given = list(answers[id]).map((v) => v.stringValue);
      return (
        correct.length === given.length &&
        correct.every((c) => given.includes(c))
      );
    }).length;

    const saved = await firestore(env, "commit", {
      writes: [
        {
          update: {
            name: attempt.name,
            fields: {
              status: text("submitted"),
              score: { integerValue: String(score) },
              total: { integerValue: String(total) },
              submittedAt: { timestampValue: new Date().toISOString() },
            },
          },
          updateMask: {
            fieldPaths: ["status", "score", "total", "submittedAt"],
          },
          currentDocument: { updateTime: attempt.updateTime },
        },
      ],
    });
    if (!saved.ok) return fail("Yakunlanmadi, qayta urinib ko'ring", 500);
  }

  const results = test.results.stringValue;
  const visible =
    test.resultsPublished?.booleanValue === true ||
    results === "instant" ||
    (results === "afterClose" &&
      Date.now() >= Date.parse(test.closesAt.timestampValue!));

  return Response.json({
    finished: true,
    title: test.title.stringValue,
    total,
    score: visible ? score : null,
  });
}
