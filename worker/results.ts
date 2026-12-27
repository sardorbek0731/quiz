import type { ServiceEnv } from "./google";
import { firestore } from "./groups";
import { handleMembers } from "./members";
import { finishAttempt } from "./attempts";
import type { Env } from "./auth";
import { answersClosed } from "./timing";
import { resultReleased } from "./resultRelease";
import {
  hasGrade,
  manualReview,
  publishManualResults,
  testDocuments,
  type ResultDoc as Doc,
  type ResultFields as Fields,
} from "./manualResults";

const fail = (error: string, status = 400) =>
  Response.json({ error }, { status });

export async function handleResults(
  request: Request,
  env: Env & ServiceEnv,
  teacherId: string,
) {
  const params = new URL(request.url).searchParams;
  const testId = params.get("testId") ?? "";
  const studentId = params.get("studentId");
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
  if (
    testDoc?.fields.teacherId.stringValue !== teacherId ||
    testDoc.fields.status.stringValue === "draft"
  ) {
    return fail("Test topilmadi", 404);
  }
  const test = testDoc.fields;

  // Qayta ishlashga ruxsat
  if (request.method === "POST" && studentId !== null) {
    if (test.status.stringValue === "cancelled")
      return fail("Test bekor qilingan");
    if (!/^[A-Za-z0-9]{1,128}$/.test(studentId))
      return fail("O'quvchi topilmadi", 404);
    const member = await read(
      `groups/${test.groupId.stringValue}/members/${studentId}`,
    );
    if (member?.fields.status.stringValue !== "approved")
      return fail("O'quvchi topilmadi", 404);

    const attempt = await read(`attempts/${testId}_${studentId}`);
    if (attempt && attempt.fields.status.stringValue !== "submitted") {
      return fail("O'quvchining urinishi hali yakunlanmagan");
    }

    const now = Date.now();
    const grantedAt = { timestampValue: new Date(now).toISOString() };
    const writes: unknown[] = [
      {
        update: {
          name: `${root}/permissions/${testId}_${studentId}`,
          fields: {
            testId: { stringValue: testId },
            studentId: { stringValue: studentId },
            grantedBy: { stringValue: teacherId },
            grantedAt,
            expiresAt: {
              timestampValue: new Date(now + 24 * 60 * 60 * 1000).toISOString(),
            },
          },
        },
      },
    ];
    // Eski urinish tarixga ko'chiriladi
    if (attempt) {
      writes.push(
        {
          update: {
            name: `${root}/attemptHistory/${crypto.randomUUID()}`,
            fields: {
              ...attempt.fields,
              retakeGrantedBy: { stringValue: teacherId },
              retakeGrantedAt: grantedAt,
            },
          },
        },
        {
          delete: attempt.name,
          currentDocument: { updateTime: attempt.updateTime },
        },
      );
    }
    const saved = await firestore(env, "commit", { writes });
    if (!saved.ok) return fail("Ruxsat berilmadi, qayta urinib ko'ring", 500);
    return Response.json({ ok: true });
  }

  // Natijalarni e'lon qilish
  if (request.method === "POST") {
    return publishManualResults(request, env, testDoc, testId);
  }

  const membersResponse = await handleMembers(
    new Request(`https://local/?groupId=${test.groupId.stringValue}`),
    env,
    teacherId,
  );
  if (!membersResponse.ok) return membersResponse;
  const members = (await membersResponse.json()) as {
    uid: string;
    name: string;
    status: string;
  }[];

  const fieldsOf = ({ fields }: Doc) => fields;
  const readFields = async (
    collection: "attemptHistory" | "permissions" | "attemptFlags",
  ) => (await testDocuments(env, testId, collection)).map(fieldsOf);
  const [loaded, history, permissions, flags] = await Promise.all([
    testDocuments(env, testId, "attempts"),
    readFields("attemptHistory"),
    readFields("permissions"),
    readFields("attemptFlags"),
  ]);

  const manual = test.results?.stringValue === "manual";
  let attempts = loaded;
  const checked = new Set<string>();
  if (test.status.stringValue === "published") {
    const expired = attempts
      .filter(
        ({ fields }) =>
          fields.status?.stringValue === "active" &&
          answersClosed(test, fields, Date.now()),
      )
      .slice(0, 4);
    for (const { fields } of expired) {
      const uid = fields.studentId.stringValue!;
      const finished = await finishAttempt(request, env, uid, "expired");
      if (finished.ok) checked.add(uid);
    }
    // O'qituvchi aynan ko'rib chiqqan ballarini tasdiqlaydi.
    if (manual && expired.length)
      attempts = await testDocuments(env, testId, "attempts");
  }
  const current = attempts.map(fieldsOf);
  const students = [];
  const approved = members.filter((m) => m.status === "approved");

  // Guruhdan chiqarilgan, lekin testni ishlagan o'quvchilar
  const removedIds = [
    ...new Set([...current, ...history].map((f) => f.studentId.stringValue!)),
  ].filter((uid) => !approved.some((m) => m.uid === uid));

  const removed: typeof approved = [];
  if (removedIds.length) {
    const users = await firestore(env, "batchGet", {
      documents: removedIds.map((uid) => `${root}/users/${uid}`),
    });
    if (!users.ok) throw new Error("Firestore o'qilmadi");
    const rows = (await users.json()) as { found?: Doc }[];
    const names = new Map(
      rows.flatMap(({ found }) =>
        found ? [[found.name, found.fields.name?.stringValue] as const] : [],
      ),
    );
    for (const uid of removedIds) {
      removed.push({
        uid,
        name: names.get(`${root}/users/${uid}`) ?? "Sobiq o'quvchi",
        status: "removed",
      });
    }
  }

  for (const member of [...approved, ...removed]) {
    const mine = (list: Fields[]) =>
      list.filter((f) => f.studentId.stringValue === member.uid);
    const attempt = mine(current)[0];
    let state = "notStarted";
    let score: number | null = null;
    let total: number | null = null;

    if (attempt && hasGrade(attempt)) {
      state = "submitted";
      score = Number(attempt.score.integerValue);
      total = Number(attempt.total.integerValue);
    } else if (attempt?.status?.stringValue === "active") {
      state = checked.has(member.uid)
        ? "checked"
        : answersClosed(test, attempt, Date.now())
          ? "expired"
          : "active";
    } else if (attempt) {
      state = "ungraded";
    }

    const previous = mine(history)
      .sort((a, b) =>
        a.startedAt.timestampValue!.localeCompare(b.startedAt.timestampValue!),
      )
      .map((f) => `${f.score.integerValue}/${f.total.integerValue}`);
    const retake =
      !attempt &&
      mine(permissions).some(
        (p) => Date.now() < Date.parse(p.expiresAt.timestampValue!),
      );

    const flag = flags.find(
      (f) =>
        f.studentId.stringValue === member.uid &&
        f.startedAt.stringValue === attempt?.startedAt.timestampValue,
    );
    const leaves = Number(flag?.leaves.integerValue ?? 0);

    students.push({
      uid: member.uid,
      name: member.name,
      state,
      score,
      total,
      released:
        manual && state === "submitted"
          ? resultReleased(test, attempt)
          : undefined,
      previous,
      retake,
      leaves,
      removed: member.status === "removed",
    });
  }

  const review = manual
    ? {
        ...(await manualReview(testDoc, attempts)),
        groupSize: approved.length,
        absent: students.filter(
          (s) => !s.removed && s.state === "notStarted" && !s.previous.length,
        ).length,
        removed: current.filter((f) =>
          removedIds.includes(f.studentId.stringValue!),
        ).length,
      }
    : undefined;
  return Response.json({
    cancelled: test.status.stringValue === "cancelled",
    canPublish: Boolean(review?.revision),
    manual: review,
    students,
  });
}
