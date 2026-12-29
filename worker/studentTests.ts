import { effectiveTest } from "./releaseRounds";
import { usablePermission } from "./permissions";
import { attemptIdOf } from "./attemptId";
import { scorePolicyOf } from "./grades";
import { analysisModeOf } from "./analysisPolicy";
import { testKindOf } from "./questionUsage";
import type { ServiceEnv } from "./google";
import { firestore } from "./groups";
import type { Env } from "./auth";
import { attemptDeadline, finalizing, timingMode } from "./timing";

type Value = {
  stringValue?: string;
  integerValue?: string;
  timestampValue?: string;
  arrayValue?: { values?: Value[] };
};
type Doc = { name: string; updateTime: string; fields: Record<string, Value> };

export async function listStudentTests(env: Env & ServiceEnv, uid: string) {
  const root = `projects/${env.VITE_FIREBASE_PROJECT_ID}/databases/(default)/documents`;

  async function readMany(paths: string[]) {
    const response = await firestore(env, "batchGet", {
      documents: paths.map((path) => `${root}/${path}`),
    });
    if (!response.ok) throw new Error("Firestore o'qilmadi");
    const rows = (await response.json()) as { found?: Doc }[];
    return new Map(
      rows.flatMap(({ found }) =>
        found ? [[found.name, found.fields] as const] : [],
      ),
    );
  }

  const read = async (path: string) =>
    (await readMany([path])).get(`${root}/${path}`);

  const user = await read(`users/${uid}`);
  const groupIds =
    user?.groupIds?.arrayValue?.values?.map((v) => v.stringValue!) ?? [];

  const lists = await Promise.all(
    groupIds.map(async (groupId) => {
      const member = await read(`groups/${groupId}/members/${uid}`);
      if (member?.status.stringValue !== "approved") return [];

      const group = await read(`groups/${groupId}`);
      const response = await firestore(env, "runQuery", {
        structuredQuery: {
          from: [{ collectionId: "tests" }],
          where: {
            fieldFilter: {
              field: { fieldPath: "groupId" },
              op: "EQUAL",
              value: { stringValue: groupId },
            },
          },
        },
      });
      if (!response.ok) throw new Error("Firestore o'qilmadi");
      const rows = (await response.json()) as { document?: Doc }[];

      return rows.flatMap(({ document }) => {
        if (document?.fields.status.stringValue !== "published") return [];
        const f = effectiveTest(document).fields;
        return [
          {
            id: document.name.split("/").pop()!,
            title: f.title.stringValue!,
            groupName: group?.name.stringValue ?? "",
            duration: Number(f.duration.integerValue),
            opensAt: f.opensAt.timestampValue!,
            closesAt: f.closesAt.timestampValue!,
            timingMode: timingMode(f),
            scorePolicy: scorePolicyOf(f),
            analysisMode: analysisModeOf(f),
            testKind: testKindOf(f),
            fields: f,
          },
        ];
      });
    }),
  );

  const tests = lists.flat();
  if (!tests.length) return Response.json([]);

  // Barcha urinish va ruxsatlar bitta so'rovda o'qiladi
  const docs = await readMany(
    tests.flatMap((t) => [
      `attempts/${t.id}_${uid}`,
      `permissions/${t.id}_${uid}`,
    ]),
  );
  // Holat server vaqti bo'yicha aniqlanadi
  const now = Date.now();

  return Response.json(
    tests.map(({ fields, ...test }) => {
      const attempt = docs.get(`${root}/attempts/${test.id}_${uid}`);
      const permission = usablePermission(
        fields,
        test.id,
        uid,
        attempt,
        docs.get(`${root}/permissions/${test.id}_${uid}`),
        now,
      );

      let state: "upcoming" | "open" | "resume" | "done" | "missed";
      if (permission) state = "open";
      else if (attempt) {
        const running =
          attempt.status.stringValue === "active" &&
          now < attemptDeadline(fields, attempt);
        state = running ? "resume" : "done";
      } else if (now >= Date.parse(test.closesAt)) state = "missed";
      else state = now < Date.parse(test.opensAt) ? "upcoming" : "open";

      return {
        ...test,
        state,
        ...(attempt &&
          finalizing(fields, attempt, now) && { finalizing: true }),
        retake: permission?.type.stringValue === "retake",
        permissionType: permission?.type.stringValue,
        permissionId: permission?.permissionId.stringValue,
        expiresAt: permission?.expiresAt.timestampValue,
        timingMode:
          permission || attempt?.permissionId ? "full" : test.timingMode,
        attemptId: attempt ? attemptIdOf(attempt) : undefined,
      };
    }),
  );
}
