import { effectiveTest, snapshotTime } from "./releaseRounds";
import { restoreCancellationTime } from "./historyStore";
import { readGroupKey } from "./gradeReadiness";
import { isArchivedAttempt, isCurrentAttempt } from "./attemptId";
import { changePermission, permissionState } from "./permissions";
import {
  pageSize,
  readResultPage,
  resultPagination,
  type Member,
} from "./resultPages";
import { needsHistory, resultRows } from "./resultRows";
import type { ServiceEnv } from "./google";
import { firestore } from "./groups";
import { handleMembers } from "./members";
import { gradeExpired } from "./grading";
import type { Env } from "./auth";
import { gradingDue } from "./timing";
import { isReleased, resultWait } from "./resultRelease";
import { readRegradeBlock, regradePath } from "./regradeGuard";
import { analysisReview } from "./analysisRelease";
import { analysisLocked, analysisModeOf } from "./analysisPolicy";
import { currentGrade, scorePolicyOf, validGrade } from "./grades";
import {
  manualReview,
  numberedHistory,
  publishManualResults,
  testDocuments,
  type ResultDoc as Doc,
} from "./manualResults";

const fail = (error: string, status = 400) =>
  Response.json({ error }, { status });

export async function handleResults(
  request: Request,
  env: Env & ServiceEnv,
  teacherId: string,
  phase: "initial" | "graded" | "interrupted" | "confirmed" = "initial",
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
  const cancelled = test.status.stringValue === "cancelled";
  if (cancelled) {
    try {
      await restoreCancellationTime(env, testId, test, testDoc.readTime);
    } catch {
      return fail(
        "Bekor qilish vaqtini tekshirib bo‘lmadi. Qayta urinib ko‘ring.",
        503,
      );
    }
  }
  // Sahifani almashtirish baholash, e’lon yoki ruxsat yozuviga o‘ta olmaydi.
  if (params.has("page") || request.headers.has("X-Results-Page")) {
    if (
      request.method !== "GET" ||
      studentId !== null ||
      params.has("confirmRelease")
    )
      return fail("Sahifa so‘rovi noto‘g‘ri.");
    const page = await readResultPage(
      env,
      testDoc,
      testDoc.readAt,
      request.headers.get("X-Results-Page"),
    );
    if (!page || !testDoc.readTime)
      return fail("Hisobot eskirgan. Natijalarni yangilang.", 412);
    const group = await firestore(env, "batchGet", {
      readTime: testDoc.readTime,
      documents: [root + "/groups/" + test.groupId.stringValue],
      mask: { fieldPaths: ["teacherId"] },
    });
    if (!group.ok) return fail("Guruhni tekshirib bo‘lmadi.", 503);
    const [owner] = (await group.json()) as { found?: Doc }[];
    if (owner?.found?.fields.teacherId?.stringValue !== teacherId)
      return fail("Guruh topilmadi", 404);
    const scope = { readTime: page.readTime };
    const members = page.rows.map(([uid, name, , membershipId]) =>
      name === null
        ? { uid, status: "removed" }
        : {
            uid,
            name,
            status: "approved",
            membershipId: membershipId ?? undefined,
          },
    );
    const [attempts, slots] = await Promise.all([
      testDocuments(env, testId, "attempts", scope, {
        field: "studentId",
        ids: page.rows.filter(([, , started]) => started).map(([uid]) => uid),
      }),
      page.hasSlots
        ? testDocuments(env, testId, "permissions", scope, {
            field: "studentId",
            ids: members.map((m) => m.uid),
          })
        : [],
    ]);
    const students = await resultRows(
      env,
      testDoc,
      page,
      members,
      attempts,
      slots,
    );
    if (!students) return fail("O‘quvchi profillari to‘liq olinmadi.", 503);
    return Response.json(
      { students },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  }

  const opening =
    request.method === "POST" &&
    studentId === null &&
    params.get("summary") === "1" &&
    params.get("confirmRelease") === "1";
  if (test.archive && request.method === "POST" && !opening)
    return fail("Avval testni arxivdan qaytaring.", 409);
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
  if (request.method === "POST" && !opening) {
    return publishManualResults(request, env, testDoc, testId);
  }

  const now = testDoc.readAt;
  if (!testDoc.readTime || !Number.isFinite(now))
    return fail("Natijalarni tekshirib bo‘lmadi. Qayta urinib ko‘ring.", 503);
  const scope = { readTime: testDoc.readTime };
  const [attempts, key] = await Promise.all([
    testDocuments(env, testId, "attempts", scope),
    cancelled ? null : readGroupKey(env, testId, test, scope).catch(() => null),
  ]);
  const keyReady = key?.ready ?? null;
  let gradingDeferred = false;
  if (
    !test.archive &&
    (phase === "initial" || phase === "interrupted") &&
    test.status.stringValue === "published"
  ) {
    const expired = attempts.filter(
      ({ fields }) =>
        fields.status?.stringValue === "active" &&
        gradingDue(test, fields, now),
    );
    if (expired.length && (!keyReady || phase === "interrupted"))
      gradingDeferred = true;
    else if (expired.length) {
      const { refresh, interrupted } = await gradeExpired(env, testId, expired);
      // Hisoblagichlar va barcha sahifalar bir xil yangi readTime dan olinadi.
      // Qayta o‘qishda baholashni takrorlamaymiz.
      if (refresh && !interrupted)
        return handleResults(request, env, teacherId, "graded");
      if (refresh) {
        const fresh = await handleResults(
          request,
          env,
          teacherId,
          "interrupted",
        ).catch(() => null);
        if (fresh && fresh.status < 500) return fresh;
        // Yangilash ham uzilsa, avvalgi nusxani ogohlantirish bilan
        // ko‘rsatamiz. Unda hali faol urinish bor, e’lon yopiq qoladi.
      }
      gradingDeferred = interrupted;
    }
  }

  // Faqat kirish yopilgan, barcha baholar tayyor va hali qayd qilinmagan
  // davrni mustahkamlaymiz. Hisobot keyin yangi readTime bilan qayta olinadi.
  const owned = attempts.filter((doc) => isCurrentAttempt(doc, testDoc));
  const current = owned.map(({ fields }) => currentGrade(test, fields));
  const gradesReady =
    owned.length === attempts.length &&
    current.every((grade) => validGrade(test, grade));
  const candidate =
    test.status.stringValue === "published" &&
    test.results?.stringValue === "afterAll" &&
    gradesReady &&
    now >= Date.parse(test.closesAt.timestampValue!)
      ? current.findIndex((grade) => !isReleased(test, grade, now, false))
      : -1;
  let unavailable = keyReady === null;
  if (opening && !test.archive && candidate !== -1 && keyReady) {
    const wait =
      phase !== "confirmed"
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
    if (!wait) return handleResults(request, env, teacherId, "confirmed");
    unavailable = true;
  }

  const membersResponse = await handleMembers(
    new Request(`https://local/?groupId=${test.groupId.stringValue}`),
    env,
    teacherId,
    scope.readTime,
  );
  if (!membersResponse.ok) return membersResponse;

  const members = (await membersResponse.json()) as Member[];
  const manual = test.results?.stringValue === "manual";
  const summary = params.has("summary");
  const checkAnalysis =
    !test.archive &&
    !cancelled &&
    analysisModeOf(test) !== "closed" &&
    !analysisLocked(test);
  // Tahlil tasdig‘i barcha ochiq urinishlar versiyasiga bog‘liq.
  // Uni tayyorlashda ham, eski testlarda ham arxivni qisqartirmaymiz.
  const needsAll =
    !summary ||
    (checkAnalysis && now >= Date.parse(test.closesAt.timestampValue!));
  const [archives, slots, archivedPermissions, block] = await Promise.all([
    (async () => {
      if (
        !needsAll &&
        (await numberedHistory(env, testDoc, attempts, scope.readTime).catch(
          () => false,
        ))
      )
        return;
      return testDocuments(env, testId, "attemptHistory", scope);
    })(),
    testDocuments(env, testId, "permissions", scope),
    summary
      ? undefined
      : testDocuments(env, testId, "permissionHistory", scope),
    (manual && !cancelled) || checkAnalysis
      ? readRegradeBlock(env, regradePath(root, testId), scope.readTime)
      : undefined,
  ]);

  const approved = members.filter((m) => m.status === "approved");
  const approvedIds = new Set(approved.map((m) => m.uid));
  const history = (archives ?? []).filter((doc) =>
    isArchivedAttempt(doc, testDoc),
  );
  const historicalIds = new Set(
    history.map((doc) => doc.fields.studentId.stringValue!),
  );
  const currentIds = new Map(current.map((f) => [f.studentId.stringValue!, f]));
  const slotIds = new Set(
    slots.map((doc) => doc.fields.studentId.stringValue!),
  );
  const participants = new Set([
    ...currentIds.keys(),
    ...historicalIds,
    ...slotIds,
  ]);
  const removed = [...participants]
    .filter((uid) => uid && !approvedIds.has(uid))
    .map((uid) => ({ uid, status: "removed" }));
  const roster = [...approved, ...removed];
  const visible = summary ? roster.slice(0, pageSize) : roster;
  const allGraded = keyReady === true && gradesReady && !unavailable;
  const snapshot = {
    readTime: scope.readTime,
    allGraded,
    releaseUnavailable: unavailable && candidate !== -1,
    numbered: archives === undefined,
  };
  const students = await resultRows(
    env,
    testDoc,
    snapshot,
    visible,
    attempts,
    slots,
    archives,
    archivedPermissions?.map((d) => d.fields),
  );
  const attempted = new Set(
    attempts.map((doc) =>
      doc.name.slice((root + "/attempts/" + testId + "_").length),
    ),
  );
  if (!students) return fail("O‘quvchi profillari to‘liq olinmadi.", 503);
  const pagination = summary
    ? await resultPagination(env, testDoc, snapshot, roster, attempted, slotIds)
    : undefined;

  // Ko‘rinmagan sahifalarda ball tekshirilmagan yoki boshqa ruxsatning
  // muddati tugagan bo‘lsa, bitta qatorni yangilash yetarli emas.
  const shown = new Set(visible.map((m) => m.uid));
  const unchecked =
    pagination &&
    current.some(
      (row) =>
        !shown.has(row.studentId.stringValue!) &&
        needsHistory(test, row, snapshot),
    );
  let nextExpiry: number | undefined;
  if (pagination && !cancelled)
    for (const { fields } of slots) {
      const uid = fields.studentId.stringValue!;
      if (shown.has(uid)) continue;
      const p = permissionState(fields, testId, uid, currentIds.get(uid), now);
      if (p.status.stringValue === "available") {
        const end = Date.parse(p.expiresAt.timestampValue!);
        if (nextExpiry === undefined || end < nextExpiry) nextExpiry = end;
      }
    }
  const review =
    manual && !test.archive
      ? {
          ...(await manualReview(
            testDoc,
            attempts,
            now,
            block?.error ??
              (!keyReady ? "Javob kalitini tekshirib bo‘lmadi." : undefined),
          )),
          groupSize: approved.length,
          absent: approved.filter(
            ({ uid }) => !historicalIds.has(uid) && !attempted.has(uid),
          ).length,
          removed: current.filter(
            (f) => !approvedIds.has(f.studentId.stringValue!),
          ).length,
        }
      : undefined;
  return Response.json({
    ...(opening && { testRevision: testDoc.updateTime }),
    pagination,
    nextExpiry,
    cancelled,
    ...(test.archive && { archived: true }),
    ...(cancelled && {
      cancelledAt: test.cancelledAt?.timestampValue,
      cancelReason: test.cancelReason?.stringValue,
    }),
    // Faol yoki tekshirilmagan urinishlar bo‘lsa, hisobotni qayta ochish
    // baholash va e’lon holatini ham yangilaydi.
    permissionSnapshot:
      !test.archive &&
      summary &&
      allGraded &&
      !gradingDeferred &&
      !block &&
      test.status.stringValue === "published" &&
      (analysisModeOf(test) === "closed" ||
        now < Date.parse(test.closesAt.timestampValue!)) &&
      !unchecked &&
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
      archives ?? [],
      slots,
      block?.error,
      key,
      scope,
    ),
    manual: review,
    students,
  });
}
