import type { ServiceEnv } from "./google";
import { firestore } from "./groups";
import { handleMembers } from "./members";
import { finishAttempt } from "./attempts";
import type { Env } from "./auth";

type Value = {
  stringValue?: string;
  integerValue?: string;
  booleanValue?: boolean;
  timestampValue?: string;
};
type Doc = { fields: Record<string, Value> };

const fail = (error: string, status = 400) =>
  Response.json({ error }, { status });

export async function handleResults(
  request: Request,
  env: Env & ServiceEnv,
  teacherId: string,
) {
  const testId = new URL(request.url).searchParams.get("testId") ?? "";
  if (!/^[0-9a-f-]{36}$/.test(testId)) return fail("Test topilmadi", 404);

  const name = `projects/${env.VITE_FIREBASE_PROJECT_ID}/databases/(default)/documents/tests/${testId}`;
  const found = await firestore(env, "batchGet", { documents: [name] });
  if (!found.ok) throw new Error("Firestore o'qilmadi");
  const [row] = (await found.json()) as { found?: Doc }[];
  const test = row.found?.fields;
  if (
    test?.teacherId.stringValue !== teacherId ||
    test.status.stringValue !== "published"
  ) {
    return fail("Test topilmadi", 404);
  }

  if (request.method === "POST") {
    const saved = await firestore(env, "commit", {
      writes: [
        {
          update: {
            name,
            fields: { resultsPublished: { booleanValue: true } },
          },
          updateMask: { fieldPaths: ["resultsPublished"] },
          currentDocument: { exists: true },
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

  const response = await firestore(env, "runQuery", {
    structuredQuery: {
      from: [{ collectionId: "attempts" }],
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
  const attempts = new Map(
    rows.flatMap(({ document }) =>
      document
        ? [[document.fields.studentId.stringValue!, document.fields] as const]
        : [],
    ),
  );

  let checked = 0;
  const students = [];
  for (const member of members.filter((m) => m.status === "approved")) {
    const attempt = attempts.get(member.uid);
    let state = "notStarted";
    let score: number | null = null;
    let total: number | null = null;

    if (attempt?.status.stringValue === "submitted") {
      state = "submitted";
      score = Number(attempt.score.integerValue);
      total = Number(attempt.total.integerValue);
    } else if (attempt) {
      const expired =
        Date.now() > Date.parse(attempt.deadline.timestampValue!) + 5000;
      state = expired ? "expired" : "active";
      // Vaqti tugaganlarni shu yerda tekshiramiz, bir so'rovda ko'pi bilan 4 ta
      if (expired && checked < 4) {
        checked++;
        const finished = await finishAttempt(request, env, member.uid);
        if (finished.ok) {
          // score faqat o'quvchiga yashiriladi, shuning uchun keyingi yangilashda o'qiladi
          state = "checked";
        }
      }
    }
    students.push({ uid: member.uid, name: member.name, state, score, total });
  }

  return Response.json({
    canPublish:
      test.results.stringValue === "manual" &&
      !test.resultsPublished?.booleanValue,
    students,
  });
}
