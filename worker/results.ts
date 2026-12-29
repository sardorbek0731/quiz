import { effectiveTest, snapshotTime } from "./releaseRounds";
import { readGroupKey } from "./gradeReadiness";
import { timeRevision } from "./extraTime";
import { attemptIdOf, isArchivedAttempt, isCurrentAttempt } from "./attemptId";
import {
  changePermission,
  permissionInfo,
  permissionState,
  permissionSummary,
  permissionType,
} from "./permissions";
import type { ServiceEnv } from "./google";
import { firestore } from "./groups";
import { handleMembers } from "./members";
import { gradeExpired } from "./grading";
import type { Env } from "./auth";
import { answersClosed, gradingDue } from "./timing";
import { isReleased, resultWait } from "./resultRelease";
import { readRegradeBlock, regradePath } from "./regradeGuard";
import { finalScores } from "./finalScore";
import { analysisReview } from "./analysisRelease";
import { analysisLocked, analysisModeOf } from "./analysisPolicy";
import { currentGrade, scorePolicyOf, validGrade } from "./grades";
import {
  manualReview,
  publishManualResults,
  testDocuments,
  type ResultDoc as Doc,
  type ResultFields as Fields,
} from "./manualResults";

const fail = (error: string, status = 400) =>
  Response.json({ error }, { status });

function byStudent(rows: Fields[]) {
  const groups = new Map<string, Fields[]>();
  for (const row of rows) {
    const uid = row.studentId.stringValue!;
    const group = groups.get(uid);
    if (group) group.push(row);
    else groups.set(uid, [row]);
  }
  return (uid: string) => groups.get(uid) ?? [];
}

export async function handleResults(
  request: Request,
  env: Env & ServiceEnv,
  teacherId: string,
  allowGrading = true,
  allowConfirm = true,
): Promise<Response> {
  const params = new URL(request.url).searchParams;
  const testId = params.get("testId") ?? "";
  const studentId = params.get("studentId");
  if (!/^[0-9a-f-]{36}$/.test(testId)) return fail("Test topilmadi", 404);

  const root = `projects/${env.VITE_FIREBASE_PROJECT_ID}/databases/(default)/documents`;

  async function readTest() {
    const response = await firestore(env, "batchGet", {
      documents: [`${root}/tests/${testId}`],
    });
    if (!response.ok) throw new Error("Firestore o'qilmadi");
    const [row] = (await response.json()) as {
      found?: Doc;
      readTime?: string;
    }[];
    return (
      row.found && {
        ...row.found,
        readAt: snapshotTime(row.readTime),
        readTime: row.readTime,
      }
    );
  }

  const testDoc = effectiveTest(await readTest());
  if (
    testDoc?.fields.teacherId.stringValue !== teacherId ||
    testDoc.fields.status.stringValue === "draft"
  ) {
    return fail("Test topilmadi", 404);
  }
  const test = testDoc.fields;

  if (request.method === "POST" && studentId !== null) {
    return changePermission(
      request,
      env,
      testDoc,
      testId,
      studentId,
      teacherId,
    );
  }

  // Natijalarni e'lon qilish
  const opening =
    request.method === "POST" &&
    params.get("summary") === "1" &&
    params.get("confirmRelease") === "1";
  if (request.method === "POST" && !opening) {
    return publishManualResults(request, env, testDoc, testId);
  }

  const now = testDoc.readAt;
  if (!testDoc.readTime || !Number.isFinite(now))
    return fail("Natijalarni tekshirib bo‘lmadi. Qayta urinib ko‘ring.", 503);
  const scope = { readTime: testDoc.readTime };
  const [attempts, key] = await Promise.all([
    testDocuments(env, testId, "attempts", scope),
    readGroupKey(env, testId, test, scope).catch(() => null),
  ]);
  const keyReady = key?.ready ?? null;
  let gradingDeferred = false;
  if (allowGrading && test.status.stringValue === "published") {
    const expired = attempts.filter(
      ({ fields }) =>
        fields.status?.stringValue === "active" &&
        gradingDue(test, fields, now),
    );
    if (expired.length && !keyReady) gradingDeferred = true;
    else if (expired.length) {
      try {
        await gradeExpired(env, testId, expired);
      } catch {
        gradingDeferred = true;
        console.warn("Natijalar oynasida avtomatik baholash kechiktirildi.");
      }
      // Yangi baholarga eski jadvalni qo‘llamaymiz. Hisobot bir marta qayta o‘qiladi.
      if (!gradingDeferred)
        return handleResults(request, env, teacherId, false);
    }
  }

  // Faqat kirish yopilgan, barcha baholar tayyor va hali qayd qilinmagan
  // davrni mustahkamlaymiz. Hisobot keyin yangi readTime bilan qayta olinadi.
  const owned = attempts.filter((doc) => isCurrentAttempt(doc, testDoc));
  const current = owned.map(({ fields }) => currentGrade(test, fields));
  const gradesReady =
    owned.length === attempts.length &&
    current.every((grade) => validGrade(test, grade));
  const attemptNames = new Set(attempts.map((doc) => doc.name));
  const candidate =
    test.status.stringValue === "published" &&
    test.results?.stringValue === "afterAll" &&
    gradesReady &&
    now >= Date.parse(test.closesAt.timestampValue!)
      ? current.findIndex((grade) => !isReleased(test, grade, now, false))
      : -1;
  let unavailable = keyReady === null;
  if (opening && candidate !== -1 && keyReady) {
    const wait = allowConfirm
      ? await resultWait(
          env,
          testId,
          testDoc,
          {
            name: owned[candidate].name,
            fields: current[candidate],
          },
          now,
          false,
        )
      : "retry";
    if (!wait) return handleResults(request, env, teacherId, false, false);
    unavailable = true;
  }

  const membersResponse = await handleMembers(
    new Request(`https://local/?groupId=${test.groupId.stringValue}`),
    env,
    teacherId,
    scope.readTime,
  );
  if (!membersResponse.ok) return membersResponse;
  const members = (await membersResponse.json()) as {
    uid: string;
    name: string;
    status: string;
  }[];

  const fieldsOf = ({ fields }: Doc) => currentGrade(test, fields);
  const readFields = async (collection: "permissionHistory" | "attemptFlags") =>
    (await testDocuments(env, testId, collection, scope)).map(fieldsOf);
  const manual = test.results?.stringValue === "manual";
  const summary = params.has("summary");
  const [archives, slots, archivedPermissions, flags, block] =
    await Promise.all([
      testDocuments(env, testId, "attemptHistory", scope),
      testDocuments(env, testId, "permissions", scope),
      summary ? [] : readFields("permissionHistory"),
      readFields("attemptFlags"),
      manual || (analysisModeOf(test) !== "closed" && !analysisLocked(test))
        ? readRegradeBlock(env, regradePath(root, testId), scope.readTime)
        : undefined,
    ]);
  const history = archives
    .filter((doc) => isArchivedAttempt(doc, testDoc))
    .map(fieldsOf);
  const permissions = slots.map(fieldsOf);

  // Ro‘yxat bitta readTime bilan olingan. Versiyasi mos kelmagan bahoni
  // validGrade alohida ajratadi, sog‘lom urinishlar ko‘rinib qoladi.
  const students = [];
  const approved = members.filter((m) => m.status === "approved");

  const approvedIds = new Set(approved.map((m) => m.uid));
  // Guruhdan chiqarilgan o‘quvchilarning urinishlari va ruxsatlari ham saqlanadi.
  const removedIds = [
    ...new Set(
      [...current, ...history, ...permissions].map(
        (f) => f.studentId.stringValue!,
      ),
    ),
  ].filter((uid) => !approvedIds.has(uid));

  const removed: typeof approved = [];
  if (removedIds.length) {
    const users = await firestore(env, "batchGet", {
      ...scope,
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

  const attemptsOf = byStudent(current);
  const historyOf = byStudent(history);
  const permissionsOf = new Map(
    slots.map((doc) => [doc.fields.studentId.stringValue, doc]),
  );
  const permissionHistoryOf = byStudent(archivedPermissions);
  const flagsOf = byStudent(flags);
  const allGraded = keyReady === true && gradesReady && !unavailable;
  for (const member of [...approved, ...removed]) {
    const attempt = attemptsOf(member.uid)[0];
    const damaged =
      !attempt && attemptNames.has(`${root}/attempts/${testId}_${member.uid}`);
    let state = damaged ? "ungraded" : "notStarted";
    let score: number | null = null;
    let total: number | null = null;

    if (attempt && validGrade(test, attempt)) {
      state = "submitted";
      score = Number(attempt.score.integerValue);
      total = Number(attempt.total.integerValue);
    } else if (attempt?.status?.stringValue === "active") {
      state = answersClosed(test, attempt, now) ? "expired" : "active";
    } else if (attempt) {
      state = "ungraded";
    }

    const archived = historyOf(member.uid);
    const previous = summary
      ? undefined
      : archived
          .sort((a, b) =>
            (a.startedAt?.timestampValue ?? "").localeCompare(
              b.startedAt?.timestampValue ?? "",
            ),
          )
          .map((f) =>
            validGrade(test, f)
              ? `${f.score.integerValue}/${f.total.integerValue}`
              : "—",
          );
    const slot = permissionsOf.get(member.uid);
    const permission =
      slot &&
      permissionInfo(
        permissionState(slot.fields, testId, member.uid, attempt, now),
      );
    const permissionHistory = summary
      ? undefined
      : permissionHistoryOf(member.uid)
          .filter(
            (p) => p.permissionId.stringValue !== permission?.permissionId,
          )
          .map(permissionInfo)
          .sort((a, b) => (b.grantedAt ?? "").localeCompare(a.grantedAt ?? ""));
    const canGrant =
      !damaged &&
      member.status === "approved" &&
      permission?.status !== "available"
        ? permissionType(test, attempt, now)
        : undefined;
    const attemptId = attempt ? attemptIdOf(attempt) : undefined;
    const flag = flagsOf(member.uid).find((f) =>
      f.attemptId?.stringValue
        ? f.attemptId.stringValue === attemptId
        : attemptId?.startsWith("legacy-") &&
          f.startedAt.stringValue === attempt?.startedAt?.timestampValue,
    );
    const leaves = Number(flag?.leaves.integerValue ?? 0);

    const released =
      state === "submitted"
        ? isReleased(test, attempt, now, allGraded)
        : undefined;
    const scores = attempt
      ? finalScores(test, attempt, released === true, archived)
      : undefined;
    const releaseUnavailable =
      unavailable && candidate !== -1 && released === false;
    students.push({
      uid: member.uid,
      attemptId,
      name: member.name,
      state,
      ...(attempt?.status?.stringValue === "active" && {
        timeRevision: timeRevision(attempt),
      }),
      ...(attempt?.needsGradeReview?.booleanValue && {
        needsGradeReview: true,
      }),
      score,
      total,
      released,
      ...(releaseUnavailable && { releaseUnavailable }),
      finalResult: scores?.finalResult ?? null,
      finalUnavailable: releaseUnavailable || scores?.finalUnavailable,
      historyCount: archived.length + (attempt ? 1 : 0),
      previous,
      ...(summary && slot && permission
        ? permissionSummary(slot, permission)
        : { permission }),
      permissionHistory,
      canGrant,
      leaves,
      removed: member.status === "removed",
    });
  }

  const review = manual
    ? {
        ...(await manualReview(
          testDoc,
          attempts,
          now,
          block?.error ??
            (!keyReady ? "Javob kalitini tekshirib bo‘lmadi." : undefined),
        )),
        groupSize: approved.length,
        absent: students.filter(
          (s) => !s.removed && s.state === "notStarted" && !s.historyCount,
        ).length,
        removed: current.filter((f) =>
          removedIds.includes(f.studentId.stringValue!),
        ).length,
      }
    : undefined;
  return Response.json({
    cancelled: test.status.stringValue === "cancelled",
    // Faol yoki tekshirilmagan urinishlar bo‘lsa, hisobotni qayta ochish
    // baholash va e’lon holatini ham yangilaydi.
    permissionSnapshot:
      summary &&
      allGraded &&
      !gradingDeferred &&
      !block &&
      test.status.stringValue === "published" &&
      (analysisModeOf(test) === "closed" ||
        now < Date.parse(test.closesAt.timestampValue!)) &&
      !students.some((s) => s.finalUnavailable)
        ? [scope.readTime, testDoc.updateTime].join("|")
        : undefined,
    gradingDeferred,
    canPublish: Boolean(review?.revision),
    scorePolicy: scorePolicyOf(test),
    analysis: await analysisReview(
      env,
      testDoc,
      attempts,
      archives,
      slots,
      block?.error,
      key,
      scope,
    ),
    manual: review,
    students,
  });
}
