import { effectiveTest, snapshotTime } from "./releaseRounds";
import { resultNotices } from "./resultViews";
import { usablePermission } from "./permissions";
import { belongsTo, readAttemptId } from "./attemptId";
import { isReleased } from "./resultRelease";
import { gradeRequirements, historyGradeFields, scorePolicyOf } from "./grades";
import { analysisModeOf } from "./analysisPolicy";
import { digest, testKindOf } from "./questionUsage";
import type { ServiceEnv } from "./google";
import { firestore, firestoreRows } from "./groups";
import { studentSnapshot } from "./studentGroups";
import type { GradeDoc as Doc } from "./grades";
import type { Env } from "./auth";
import {
  attemptDeadline,
  attemptTimingFields,
  entryWindow,
  finalizing,
  gradingTime,
  timingMode,
} from "./timing";

export async function listStudentTests(
  env: Env & ServiceEnv,
  uid: string,
  confirmRelease = false,
  dashboard?: { knownMemberships: string | null },
) {
  const snapshot = await studentSnapshot(env, uid);
  const options = { headers: { "Cache-Control": "private, no-store" } };
  if (!dashboard)
    return Response.json(
      await testsForGroups(env, snapshot, confirmRelease),
      options,
    );

  // Kalit faqat qayta o‘qishni tejaydi. Qurilma taymeri uxlab qolsa ham
  // serverdagi eng yaqin o‘zgarishdan so‘ng eski ro‘yxat yaroqsiz.
  const { groups, membershipRevision, versions } = snapshot;
  const version = await digest([uid, versions.sort()]);
  const now = snapshotTime(snapshot.readTime);
  const known = dashboard.knownMemberships;
  const [previous, until] = known?.split(":") ?? [];
  if (previous === version && (until === "0" || now < Number(until)))
    return Response.json(
      { groups, membershipRevision, memberships: known, unchanged: true },
      options,
    );

  const failedGroups: string[] = [];
  const loaded = await testsForGroups(
    env,
    snapshot,
    confirmRelease,
    failedGroups,
  );
  const partial = failedGroups.length > 0;
  const tests = partial && !loaded.length ? null : loaded;
  let next = Infinity;
  for (const test of tests ?? [])
    if (test.refreshInMs) next = Math.min(next, test.refreshInMs);
  const expires = Number.isFinite(next) ? now + next : 0;
  const memberships = partial ? "" : `${version}:${expires}`;
  return Response.json(
    {
      groups,
      membershipRevision,
      memberships,
      tests,
      ...(partial && { failedGroups }),
    },
    options,
  );
}

async function testsForGroups(
  env: Env & ServiceEnv,
  snapshot: Awaited<ReturnType<typeof studentSnapshot>>,
  confirmRelease: boolean,
  failedGroups?: string[],
) {
  const { groups, readTime } = snapshot;
  const approved = groups.filter((g) => g.status === "approved");
  const lists = await Promise.allSettled(
    approved.map((group) => groupTests(env, readTime, group)),
  );

  function collect<T>(results: PromiseSettledResult<T[]>[]) {
    return results.flatMap((result, index) => {
      if (result.status === "fulfilled") return result.value;
      if (!failedGroups) throw result.reason;
      console.error(result.reason);
      failedGroups.push(approved[index].id);
      return [];
    });
  }

  const tests = collect(lists);
  // Keep the common case at one batch. A failure of the shared read
  // gets one isolated retry per non-empty group at the same snapshot.
  const load = (items: typeof tests) =>
    studentRows(env, snapshot, items, confirmRelease);
  if (!failedGroups) return load(tests);
  try {
    return await load(tests);
  } catch (error) {
    const populated = lists.filter(
      (r) => r.status === "fulfilled" && r.value.length,
    );
    if (populated.length <= 1) {
      if (tests.length) failedGroups.push(tests[0].groupId);
      console.error(error);
      return [];
    }
    return collect(
      await Promise.allSettled(
        lists.map((r) => load(r.status === "fulfilled" ? r.value : [])),
      ),
    );
  }
}

async function groupTests(
  env: Env & ServiceEnv,
  readTime: string | undefined,
  { id: groupId, name: groupName }: { id: string; name: string },
) {
  // Leave time for the healthy groups and their metadata before the
  // student dashboard's 15-second request timeout.
  const response = await firestore(
    env,
    "runQuery",
    {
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
    },
    AbortSignal.timeout(4000),
  );
  const rows = await firestoreRows<{ document?: Doc }>(response);

  return rows.flatMap(({ document }) => {
    if (document && document.fields.groupId?.stringValue !== groupId)
      throw new Error("Test guruhi mos emas.");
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
        groupName,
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
}

async function studentRows(
  env: Env & ServiceEnv,
  {
    root,
    uid,
    readMany,
    readTime,
    membershipIds,
  }: Awaited<ReturnType<typeof studentSnapshot>>,
  tests: Awaited<ReturnType<typeof groupTests>>,
  confirmRelease: boolean,
) {
  if (!tests.length) return [];

  // Ro‘yxatda tanlangan javoblar, savol tartibi va ruxsat sababi kerak emas.
  const docs = await readMany(
    tests.flatMap((t) => [
      `attempts/${t.id}_${uid}`,
      `permissions/${t.id}_${uid}`,
    ]),
    [
      ...new Set([
        ...historyGradeFields,
        ...attemptTimingFields,
        "windowId",
        "membershipId",
        "resultsRound",
        "gradedAt",
        "type",
        "forAttemptId",
        "expiresAt",
      ]),
    ],
    AbortSignal.timeout(3000),
  );
  const now = snapshotTime(readTime);
  const viewPaths = tests
    .filter((t) => {
      const sheet = docs.get(`${root}/attempts/${t.id}_${uid}`)?.fields;
      return (
        (sheet?.status?.stringValue === "submitted" &&
          isReleased(t.fields, sheet, now, true)) ||
        sheet?.previousReleasedId
      );
    })
    .map((t) => `resultViews/${t.id}_${uid}`);
  const views = viewPaths.length
    ? await readMany(viewPaths, undefined, AbortSignal.timeout(2000)).catch(
        () => null,
      )
    : new Map();

  return Promise.all(
    tests.map(async ({ fields, updateTime, ...test }) => {
      const sheet = docs.get(`${root}/attempts/${test.id}_${uid}`);
      const attempt = sheet?.fields;
      const attemptId = attempt && readAttemptId(attempt);
      if (
        sheet &&
        (!attempt ||
          !attemptId ||
          (attempt.status?.stringValue === "active" &&
            attempt.membershipId?.stringValue !==
              membershipIds.get(test.groupId) &&
            now < gradingTime(fields, attempt)) ||
          !belongsTo(attempt, test.id, uid, fields.teacherId?.stringValue) ||
          !["active", "submitted"].includes(attempt.status?.stringValue ?? ""))
      ) {
        return {
          ...test,
          state: "unavailable" as const,
          refreshInMs: undefined,
        };
      }
      const window = entryWindow(fields, now);
      const permission =
        window === "invalid"
          ? undefined
          : usablePermission(
              fields,
              test.id,
              uid,
              attempt,
              docs.get(`${root}/permissions/${test.id}_${uid}`)?.fields,
              now,
              membershipIds.get(test.groupId),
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

      // Topshirilgan testda ham natija ochilishi uchun vaqt chegarasi bor.
      // Ruxsat muddati undan kechroq tugashi mumkin.
      if (
        attempt?.status?.stringValue === "submitted" &&
        !isReleased(fields, attempt, now, false) &&
        ["afterClose", "afterAll"].includes(
          fields.results?.stringValue ?? "afterClose",
        )
      ) {
        const close = Date.parse(test.closesAt);
        if (close > now) next = Math.min(next ?? Infinity, close);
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
              views.get(`${root}/resultViews/${test.id}_${uid}`)?.fields,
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
        attemptId,
        windowId:
          state === "resume" ? attempt?.windowId?.stringValue : undefined,
      };
    }),
  );
}
