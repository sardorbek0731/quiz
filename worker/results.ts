import type { ServiceEnv } from "./google";
import { firestore } from "./groups";
import { handleMembers } from "./members";
import { finishAttempt } from "./attempts";
import type { Env } from "./auth";
import { answersClosed } from "./timing";

type Value = {
  stringValue?: string;
  integerValue?: string;
  booleanValue?: boolean;
  timestampValue?: string;
};
type Fields = Record<string, Value>;
type Doc = { name: string; updateTime: string; fields: Fields };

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

  async function query(collectionId: string) {
    const response = await firestore(env, "runQuery", {
      structuredQuery: {
        from: [{ collectionId }],
        where: {
          fieldFilter: {
            field: { fieldPath: "testId" },
            op: "EQUAL",
            value: { stringValue: testId },
          },
        },
      },
    });
    if (!response.ok) throw new Error("Firestore o'qilmadi");
    const rows = (await response.json()) as { document?: Doc }[];
    return rows.flatMap(({ document }) => (document ? [document.fields] : []));
  }

  const testDoc = await read(`tests/${testId}`);
  const test = testDoc?.fields;
  if (
    test?.teacherId.stringValue !== teacherId ||
    test.status.stringValue === "draft"
  ) {
    return fail("Test topilmadi", 404);
  }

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
    if (
      test.status.stringValue !== "published" ||
      test.results?.stringValue !== "manual"
    ) {
      return fail(
        "Faqat faol testning qo'lda e'lon qilish rejimida ruxsat beriladi.",
      );
    }
    if (test.resultsPublished?.booleanValue) return Response.json({ ok: true });
    const saved = await firestore(env, "commit", {
      writes: [
        {
          update: {
            name: testDoc!.name,
            fields: { resultsPublished: { booleanValue: true } },
          },
          updateMask: { fieldPaths: ["resultsPublished"] },
          currentDocument: { updateTime: testDoc!.updateTime },
        },
      ],
    });
    if (!saved.ok) return fail("E'lon qilinmadi", 500);
    return Response.json({ ok: true });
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

  const [current, history, permissions, flags] = await Promise.all([
    query("attempts"),
    query("attemptHistory"),
    query("permissions"),
    query("attemptFlags"),
  ]);

  let checked = 0;
  const students = [];
  const approved = members.filter((m) => m.status === "approved");

  // Guruhdan chiqarilgan, lekin testni ishlagan o'quvchilar
  const removedIds = [
    ...new Set([...current, ...history].map((f) => f.studentId.stringValue!)),
  ].filter((uid) => !approved.some((m) => m.uid === uid));

  const removed: typeof approved = [];
  if (removedIds.length) {
    const users = await firestore(env, "batchGet", {
      documents: removedIds.map(
        (uid) =>
          `projects/${env.VITE_FIREBASE_PROJECT_ID}/databases/(default)/documents/users/${uid}`,
      ),
    });
    if (!users.ok) throw new Error("Firestore o'qilmadi");
    const rows = (await users.json()) as { found?: Doc & { name: string } }[];
    removed.push(
      ...rows.flatMap(({ found }) =>
        found
          ? [
              {
                uid: found.name.split("/").pop()!,
                name: found.fields.name.stringValue!,
                status: "removed",
              },
            ]
          : [],
      ),
    );
  }

  for (const member of [...approved, ...removed]) {
    const mine = (list: Fields[]) =>
      list.filter((f) => f.studentId.stringValue === member.uid);
    const attempt = mine(current)[0];
    let state = "notStarted";
    let score: number | null = null;
    let total: number | null = null;

    if (attempt?.status.stringValue === "submitted") {
      state = "submitted";
      score = Number(attempt.score.integerValue);
      total = Number(attempt.total.integerValue);
    } else if (attempt) {
      const expired = answersClosed(test, attempt, Date.now());
      state = expired ? "expired" : "active";
      // Vaqti tugaganlar shu yerda tekshiriladi, bir so'rovda ko'pi bilan 4 ta
      if (expired && checked < 4) {
        checked++;
        const finished = await finishAttempt(
          request,
          env,
          member.uid,
          "expired",
        );
        if (finished.ok) state = "checked";
      }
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
      previous,
      retake,
      leaves,
      removed: member.status === "removed",
    });
  }

  return Response.json({
    canPublish:
      test.status.stringValue === "published" &&
      test.results?.stringValue === "manual" &&
      !test.resultsPublished?.booleanValue,
    students,
  });
}
