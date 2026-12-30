import { effectiveTest, snapshotTime } from "./releaseRounds";
import { resultNotices } from "./resultViews";
import { usablePermission } from "./permissions";
import { attemptIdOf } from "./attemptId";
import { isReleased } from "./resultRelease";
import { gradeRequirements, scorePolicyOf } from "./grades";
import { analysisModeOf } from "./analysisPolicy";
import { testKindOf } from "./questionUsage";
import type { ServiceEnv } from "./google";
import { firestore, firestoreRows } from "./groups";
import { orderedStudentRows } from "./members";
import type { GradeDoc as Doc } from "./grades";
import type { Env } from "./auth";
import {
  attemptDeadline,
  entryWindow,
  finalizing,
  gradingTime,
  timingMode,
} from "./timing";

export async function listStudentTests(
  env: Env & ServiceEnv,
  uid: string,
  confirmRelease = false,
) {
  const root = `projects/${env.VITE_FIREBASE_PROJECT_ID}/databases/(default)/documents`;

  let readTime: string | undefined;
  async function readMany(paths: string[]) {
    const documents = paths.map((path) => `${root}/${path}`);
    const response = await firestore(env, "batchGet", {
      documents,
      readTime,
    });
    const rows = await firestoreRows<{
      found?: Doc;
      missing?: string;
      readTime?: string;
    }>(response);
    if (!orderedStudentRows(documents, rows))
      throw new Error("Ro‘yxat to‘liq olinmadi");
    readTime ??= rows[0]?.readTime;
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
        readTime,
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
      const rows = await firestoreRows<{ document?: Doc }>(response);

      return rows.flatMap(({ document }) => {
        const status = document?.fields.status?.stringValue;
        if (!document || (status !== "published" && status !== "archived"))
          return [];
        const f = effectiveTest(document).fields;
        if (f.status.stringValue !== "published") return [];
        return [
          {
            id: document.name.split("/").pop()!,
            title: f.title.stringValue!,
            groupId,
            groupName: group?.name?.stringValue ?? "",
            questionCount: gradeRequirements(f).total,
            duration: Number(f.duration.integerValue),
            opensAt: f.opensAt?.timestampValue ?? "",
            closesAt: f.closesAt?.timestampValue ?? "",
            timingMode: timingMode(f),
            scorePolicy: scorePolicyOf(f),
            analysisMode: analysisModeOf(f),
            testKind: testKindOf(f),
            fields: f,
            updateTime: document.updateTime,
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
  const now = snapshotTime(readTime);
  const viewPaths = tests
    .filter((t) => {
      const sheet = docs.get(`${root}/attempts/${t.id}_${uid}`);
      return (
        (sheet?.status?.stringValue === "submitted" &&
          isReleased(t.fields, sheet, now, true)) ||
        sheet?.previousReleasedId
      );
    })
    .map((t) => `resultViews/${t.id}_${uid}`);
  const views = viewPaths.length
    ? await readMany(viewPaths).catch(() => null)
    : new Map();

  return Response.json(
    await Promise.all(
      tests.map(async ({ fields, updateTime, ...test }) => {
        const attempt = docs.get(`${root}/attempts/${test.id}_${uid}`);
        const window = entryWindow(fields, now);
        const permission =
          window === "invalid"
            ? undefined
            : usablePermission(
                fields,
                test.id,
                uid,
                attempt,
                docs.get(`${root}/permissions/${test.id}_${uid}`),
                now,
              );

        const finishing = attempt && finalizing(fields, attempt, now);
        let state:
          | "upcoming"
          | "open"
          | "resume"
          | "done"
          | "missed"
          | "unopened"
          | "invalid";
        let next: number | undefined;
        if (permission) {
          state = "open";
          next = Date.parse(permission.expiresAt.timestampValue!);
        } else if (attempt) {
          const end = attemptDeadline(fields, attempt);
          const running = attempt.status.stringValue === "active" && now < end;
          state = running ? "resume" : "done";
          if (running) next = end;
          else if (finishing) next = gradingTime(fields, attempt);
        } else if (window === "closed") state = "missed";
        else if (window === "unopened") {
          state = "unopened";
          next = Date.parse(test.opensAt);
        } else if (window === "scheduled") {
          state = "upcoming";
          next = Date.parse(test.opensAt);
        } else {
          state = window;
          if (window === "open") next = Date.parse(test.closesAt);
        }

        const notices =
          attempt && views && readTime
            ? await resultNotices(
                env,
                root,
                uid,
                test.id,
                fields,
                attempt,
                views.get(`${root}/resultViews/${test.id}_${uid}`),
                readTime,
                confirmRelease ? updateTime : undefined,
              ).catch(() => null)
            : [];
        return {
          ...test,
          ...(notices?.length && { notices }),
          ...(((!views && attempt) || !notices) && {
            noticesUnavailable: true,
          }),
          state,
          ...(next && next > now && { refreshInMs: next - now }),
          ...(finishing && { finalizing: true }),
          retake: permission?.type.stringValue === "retake",
          permissionType: permission?.type.stringValue,
          permissionId: permission?.permissionId.stringValue,
          expiresAt: permission?.expiresAt.timestampValue,
          timingMode:
            permission || attempt?.permissionId ? "full" : test.timingMode,
          attemptId: attempt ? attemptIdOf(attempt) : undefined,
        };
      }),
    ),
    { headers: { "Cache-Control": "private, no-store" } },
  );
}
