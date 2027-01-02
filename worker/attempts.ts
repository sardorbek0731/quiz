import type { ServiceEnv } from "./google";
import { orderedDocuments, firestore, scheduleChange } from "./groups";
import { memberPath, studentCommit } from "./members";
import { checkAccess, type Env } from "./auth";
import { usablePermission } from "./permissions";
import { readRegradeBlock, regradeBlock, regradePath } from "./regradeGuard";
import { digest, testKindOf, usageGate } from "./questionUsage";
import { studentScores } from "./finalScore";
import { studentResult } from "./studentResult";
import {
  analysisLocked,
  analysisModeOf,
  lockedMessage,
} from "./analysisPolicy";
import {
  isReleased,
  preserveRound,
  retryRelease,
  resultWait,
  saveGrade,
} from "./resultRelease";
import {
  attemptChange,
  attemptNumberOf,
  historyPageOf,
  currentGrade,
  gradeRequirements,
  scorePolicyOf,
  validGrade,
  list,
  type GradeDoc as Doc,
  type GradeFields as Fields,
} from "./grades";
import {
  effectiveTest,
  snapshotTime,
  testWrites,
  releaseStats,
  resultReleased,
} from "./releaseRounds";
import {
  attemptIdOf,
  checkOwner,
  deviceChanged,
  isCurrentAttempt,
  matchesAttempt,
  matchesWindow,
  staleAttempt,
  windowChanged,
} from "./attemptId";
import {
  answersClosed,
  attemptDeadline,
  attemptTimingFields,
  entryWindow,
  gradingDue,
  gradingTime,
  initialDeadline,
  nextGradeAt,
  timingMode,
  workClosures,
} from "./timing";

const fail = (error: string, status = 400) =>
  Response.json({ error }, { status });
const readUnavailable = () =>
  fail("Urinishni tekshirib bo‘lmadi. Qayta urinib ko‘ring.", 503);
const text = (value: string) => ({ stringValue: value });

// Kutish muddati javob kiritish uchun qo‘shimcha vaqt bermaydi.
function finishingResponse(test: Fields, attempt: Fields, sync = false) {
  const wait = Math.max(0, gradingTime(test, attempt) - Date.now());
  const attemptId = attemptIdOf(attempt);
  return Response.json(
    sync
      ? { remaining: 0, attemptId }
      : {
          code: "FINALIZING",
          attemptId,
          error:
            "Oxirgi javoblar saqlanmoqda. Birozdan so'ng qayta tekshiring.",
        },
    {
      status: sync ? 200 : 425,
      headers: { "X-Grading-Wait-Ms": String(wait) },
    },
  );
}

async function readAttemptDocs(
  env: Env & ServiceEnv,
  documents: string[],
  fieldPaths?: string[],
  readTime?: string,
) {
  const response = await firestore(env, "batchGet", {
    documents,
    mask: fieldPaths && { fieldPaths },
    readTime,
  }).catch(() => null);
  if (!response?.ok) return;
  const rows = await response.json().catch(() => null);
  if (Array.isArray(rows)) return orderedDocuments(documents, rows);
}

function answerRevisions(attempt: Fields): Record<string, string> {
  const revisions = attempt.answerRevisions?.mapValue?.fields;
  return Object.fromEntries(
    Object.keys(attempt.answers?.mapValue?.fields ?? {}).map((id) => [
      id,
      revisions?.[id]?.stringValue ?? "legacy",
    ]),
  );
}

const changedAnswer = () =>
  Response.json(
    {
      code: "ANSWER_CHANGED",
      error: "Javoblar o'zgargan. Yangilangan javoblarni tekshiring.",
    },
    { status: 409 },
  );

async function checkSubmittedAnswers(request: Request, attempt: Fields) {
  // Bo'sh PATCH ba'zi muhitlarda ham oqim sifatida keladi.
  const body = await request.text();
  if (!body) return attempt.answerRevisions ? staleAttempt() : undefined;
  let seen: Record<string, unknown> | undefined;
  try {
    seen = JSON.parse(body)?.answerRevisions;
  } catch {
    return fail("Javoblar versiyasi noto'g'ri");
  }
  const actual = answerRevisions(attempt);
  if (
    !seen ||
    typeof seen !== "object" ||
    Array.isArray(seen) ||
    Object.keys(seen).length !== Object.keys(actual).length ||
    Object.entries(actual).some(([id, version]) => seen[id] !== version)
  )
    return changedAnswer();
}

// Tasdiq test, o‘quvchi, oxirgi urinish va aynan ko‘rilgan ruxsatga tegishli.
function entry(
  test: Doc,
  testId: string,
  uid: string,
  previous: Doc | undefined,
  slot: Doc | undefined,
  now: number,
  membershipId?: string,
) {
  const permission = usablePermission(
    test.fields,
    testId,
    uid,
    previous?.fields,
    slot?.fields,
    now,
    membershipId,
  );
  const revision = [
    testId,
    uid,
    test.updateTime,
    previous?.updateTime ?? "none",
    slot?.updateTime ?? "first",
    permission?.permissionId.stringValue ?? "normal",
    ...(membershipId ? [membershipId] : []),
  ].join("_");
  return { permission, revision };
}

async function createAttempt(
  env: Env & ServiceEnv,
  root: string,
  testId: string,
  uid: string,
  test: Doc,
  revision: string,
  fields: Fields,
  byPermission: boolean,
) {
  const groupName = `${root}/groups/${test.fields.groupId.stringValue}`;
  const memberName = groupName + "/members/" + uid;
  const permissionName = `${root}/permissions/${testId}_${uid}`;
  const name = `${root}/attempts/${testId}_${uid}`;
  const jobName = regradePath(root, testId);
  const documents = [
    test.name,
    groupName,
    memberName,
    permissionName,
    name,
    jobName,
  ];
  if (env.attemptSession) documents.push(env.attemptSession.path);
  if (byPermission && test.fields.results?.stringValue === "afterAll")
    documents.push(root + "/attemptChanges/" + testId);
  // Kirish yopilishidan avval boshlangan so‘rov boshqa testning tahlili
  // ochilganidan so‘ng yangi urinishni saqlab qolmasin.
  const teacher = test.fields.teacherId?.stringValue;
  if (teacher && testKindOf(test.fields) === "control")
    documents.push(usageGate(root, teacher));
  const response = await firestore(env, "batchGet", {
    documents,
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
    if (!orderedDocuments(documents, rows))
      return fail("Testni boshlashda xatolik yuz berdi.", 503);
    const get = (key: string) => rows.find((r) => r.found?.name === key)?.found;
    if (env.attemptSession)
      checkAccess(env.attemptSession, get(env.attemptSession.path));
    const previous = get(name),
      slot = get(permissionName);
    if (
      get(test.name)?.updateTime !== test.updateTime ||
      (previous && !isCurrentAttempt(previous, test)) ||
      get(groupName)?.fields.teacherId?.stringValue !== teacher ||
      get(groupName)?.fields.archived?.booleanValue ||
      analysisLocked(test.fields) ||
      get(memberName)?.fields.status?.stringValue !== "approved"
    )
      return staleAttempt();
    // Eski oynadagi tasdiq ruxsatni ishlatib yoki urinishni arxivlab qo‘ymasin.
    const block = regradeBlock(rows, jobName);
    if (block) return fail(block.error, block.status);
    const now = Date.now();
    const checked = entry(
      test,
      testId,
      uid,
      previous,
      slot,
      now,
      get(memberName)?.fields.membershipId?.stringValue,
    );
    const { permission } = checked;
    const window = entryWindow(test.fields, now);
    const closed = window === "closed" || window === "unopened";
    if (
      checked.revision !== revision ||
      window === "invalid" ||
      (!permission && (previous || window !== "open"))
    )
      return staleAttempt();
    const writes: unknown[] = [];
    // Faqat raqamlash joriy qilingandan keyin e’lon qilingan testlar.
    // Raqam arxiv va ruxsat bilan bir tranzaksiyada yoziladi.
    const pageSize = Number(test.fields.historyPageSize?.integerValue);
    const previousNumber = previous
      ? Number(previous.fields.attemptNumber?.integerValue)
      : 0;
    if (pageSize && Number.isSafeInteger(previousNumber))
      fields.attemptNumber = { integerValue: String(previousNumber + 1) };
    if (permission && slot) {
      // Kirish yopilgach barcha baholar tayyor bo‘lgan bo‘lsa, birinchi
      // yangi urinishdan avval butun guruhning ochiq natijalarini saqlaymiz.
      const mode = test.fields.results?.stringValue ?? "afterClose";
      const stats = releaseStats(test.fields);
      const releaseGroup =
        closed &&
        mode === "afterAll" &&
        (await preserveRound(
          env,
          testId,
          test.fields,
          transaction,
          stats.include,
        ));
      if (releaseGroup === "retry") return fail(retryRelease, 503);
      if (releaseGroup)
        writes.push(
          ...testWrites(test, {}, { cause: "entry", stats: stats.data }),
        );
      if (previous) {
        const old = previous.fields;
        const id = attemptIdOf(old);
        fields.previousAttemptId = text(id);
        const released = isReleased(test.fields, old, now, releaseGroup);
        writes.push({
          update: {
            name: root + "/attemptHistory/" + id,
            fields: {
              ...old,
              ...(fields.attemptNumber && {
                historyPage: text(
                  String(historyPageOf(previousNumber, pageSize)),
                ),
              }),
              attemptId: text(id),
              releasedAtArchive: { booleanValue: released },
              ...(released &&
                mode === "afterClose" &&
                !resultReleased(test.fields, old) && {
                  releaseClose: test.fields.closesAt,
                }),
              archivedAt: fields.startedAt,
              retakePermissionId: permission.permissionId,
            },
          },
          currentDocument: { exists: false },
        });
        const last = released ? text(id) : old.previousReleasedId;
        if (last) fields.previousReleasedId = last;
      }
      fields.permissionId = permission.permissionId;
      fields.permissionType = permission.type;
      writes.push({
        update: {
          name: permissionName,
          fields: {
            ...permission,
            status: text("used"),
            attemptId: fields.attemptId,
            usedAt: fields.startedAt,
          },
        },
        currentDocument: { updateTime: slot.updateTime },
      });
    } else if (
      slot?.fields.status?.stringValue === "available" &&
      slot.fields.type?.stringValue === "makeup" &&
      now < Date.parse(slot.fields.expiresAt.timestampValue!)
    ) {
      // Qayta ochilgan umumiy oynada oddiy urinish boshlandi.
      writes.push({
        update: {
          name: permissionName,
          fields: {
            ...slot.fields,
            status: text("revoked"),
            revokedBy: text("system"),
            revokedAt: fields.startedAt,
            revokeReason: text("O‘quvchi umumiy kirish vaqtida boshladi."),
          },
        },
        currentDocument: { updateTime: slot.updateTime },
      });
    }
    writes.push(
      {
        update: { name, fields },
        currentDocument: previous
          ? { updateTime: previous.updateTime }
          : { exists: false },
      },
      attemptChange(root, testId),
      // A removal that saw no attempts must conflict with a concurrent first start.
      scheduleChange(memberName),
    );
    const result = await firestore(env, "commit", { transaction, writes });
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

// Taymerga jadval, urinish egasi va javoblar kerak. Savollar tartibi,
// test matni va baholar faqat testni ochishda yoki yakunlashda olinadi.
const syncFields = [
  "membershipId",
  "status",
  "archive",
  "groupId",
  "teacherId",
  "studentId",
  "testId",
  "attemptId",
  "deviceId",
  "windowId",
  ...attemptTimingFields,
  "workClosures",
  "duration",
  "closesAt",
  "closedThrough",
  "earlierClosings",
  "scheduleBoundary",
  "answers",
  "answerRevisions",
];

// Tasdiq faqat ko‘rilgan urinish holati, muddat va yangi qurilma uchun.
// Ko‘rib chiqishda savollarni o‘qimaymiz, boshqaruvni ham o‘zgartirmaymiz.
async function reviewTransfer(
  doc: Doc,
  deadline: number,
  device: string,
  confirmed: string | null,
) {
  const attempt = doc.fields;
  if (!doc.updateTime) return readUnavailable();
  const revision = await digest([doc.name, doc.updateTime, deadline, device]);
  const remaining = deadline - Date.now();
  if (attempt.status.stringValue !== "active" || !(remaining > 0))
    return staleAttempt();
  if (confirmed === revision) return;
  if (confirmed !== null) return staleAttempt();
  return Response.json(
    {
      code: "CONFIRM_TRANSFER",
      testId: attempt.testId.stringValue,
      attemptId: attemptIdOf(attempt),
      revision,
      remaining,
      answered: Object.values(attempt.answers?.mapValue?.fields ?? {}).filter(
        (choice) => list(choice).length > 0,
      ).length,
    },
    { status: 409, headers: { "Cache-Control": "private, no-store" } },
  );
}

export async function startAttempt(
  request: Request,
  env: Env & ServiceEnv,
  uid: string,
) {
  const params = new URL(request.url).searchParams;
  const requestId = request.headers.get("X-Start-Request");
  const checking = params.has("checkStart");
  const windowId = request.headers.get("X-Attempt-Window");
  if (
    windowId !== null &&
    (!validChangeId(windowId) || !request.headers.get("X-Device"))
  )
    return staleAttempt();
  if (
    request.headers.has("X-Transfer-Revision") &&
    (!windowId ||
      !params.has("resume") ||
      params.has("result") ||
      params.has("sync") ||
      request.headers.has("X-Previous-Window"))
  )
    return staleAttempt();
  if (requestId !== null || checking) {
    // Tasdiqlashda versiya majburiy. Tiklashda esa uni umuman qabul qilmaymiz.
    const hasRevision = request.headers.has("X-Start-Revision");
    if (
      !validChangeId(requestId) ||
      !request.headers.get("X-Device") ||
      (checking ? hasRevision : !hasRevision) ||
      request.headers.has("X-Attempt-Id") ||
      ["preview", "resume", "sync", "result"].some((key) => params.has(key))
    )
      return staleAttempt();
  }
  const response = await openAttempt(request, env, uid, requestId, checking);
  if (requestId && response.ok) {
    response.headers.set("X-Start-Request", requestId);
    response.headers.set("Cache-Control", "private, no-store");
  }
  return response;
}

async function openAttempt(
  request: Request,
  env: Env & ServiceEnv,
  uid: string,
  requestId: string | null,
  checking: boolean,
): Promise<Response> {
  const params = new URL(request.url).searchParams;
  const testId = params.get("testId") ?? "";
  if (!/^[0-9a-f-]{36}$/.test(testId)) return fail("Test topilmadi", 404);

  const root = `projects/${env.VITE_FIREBASE_PROJECT_ID}/databases/(default)/documents`;
  const syncing = params.has("sync") && !params.has("result");
  const checkingFinish = params.has("checkFinish");
  if (
    checkingFinish &&
    (!syncing ||
      params.has("resume") ||
      !validChangeId(request.headers.get("X-Previous-Window")) ||
      !validChangeId(request.headers.get("X-Attempt-Window")) ||
      request.headers.get("X-Previous-Window") ===
        request.headers.get("X-Attempt-Window"))
  )
    return staleAttempt();
  const resuming = params.has("resume") && !syncing && !params.has("result");
  const together = syncing || resuming || !!requestId;
  const path = `${root}/attempts/${testId}_${uid}`;
  const testPath = `${root}/tests/${testId}`;
  const rows = await readAttemptDocs(
    env,
    together ? [testPath, path] : [testPath],
    syncing ? syncFields : undefined,
  );
  if (!rows) return readUnavailable();
  const [testRow] = rows;
  const testDoc = effectiveTest(testRow.found);
  if (testDoc?.fields.status.stringValue !== "published")
    return fail("Test topilmadi", 404);
  const test = testDoc.fields;
  const members = await readAttemptDocs(
    env,
    [memberPath(testDoc, uid)],
    ["status", "membershipId"],
    together ? testRow.readTime : undefined,
  );
  if (!members) return readUnavailable();
  if (members[0].found?.fields.status?.stringValue !== "approved")
    return fail("Test topilmadi", 404);

  const membershipId = members[0].found.fields.membershipId?.stringValue;
  if (params.has("result")) return finishAttempt(request, env, uid, "result");
  if (
    test.archive &&
    (checking ||
      params.has("preview") ||
      request.headers.has("X-Start-Revision"))
  )
    return fail("Test yakunlangan.", 409);
  const preview = params.has("preview");
  const attemptRow = together
    ? rows[1]
    : (await readAttemptDocs(env, [path]))?.[0];
  if (!attemptRow) return readUnavailable();
  const existing = attemptRow.found;
  if (existing && !isCurrentAttempt(existing, testDoc))
    return fail("Urinish topilmadi", 404);
  if (
    existing?.fields.status?.stringValue === "active" &&
    existing.fields.membershipId?.stringValue !== membershipId &&
    !gradingDue(test, existing.fields, Date.now())
  )
    return staleAttempt();
  const creating =
    preview || checking || request.headers.has("X-Start-Revision");
  if (
    creating &&
    (params.has("sync") ||
      params.has("resume") ||
      request.headers.has("X-Attempt-Id"))
  )
    return staleAttempt();
  const device = request.headers.get("X-Device") ?? "";
  const windowId = request.headers.get("X-Attempt-Window");
  const replay =
    requestId !== null &&
    existing?.fields.startRequestId?.stringValue === requestId;
  // Tekshiruv hech qachon urinish yaratmaydi yoki qurilmani almashtirmaydi.
  if (checking && !replay) return staleAttempt();
  if (replay) {
    if (
      request.headers.has("X-Start-Revision") &&
      existing.fields.startRevision?.stringValue !==
        request.headers.get("X-Start-Revision")
    )
      return staleAttempt();
    if (existing.fields.deviceId?.stringValue !== device)
      return deviceChanged();
    if (!matchesWindow(request, existing.fields)) return windowChanged();
    if (
      existing.fields.status?.stringValue !== "active" ||
      !(attemptDeadline(test, existing.fields) > Date.now())
    )
      return fail(
        "Urinish vaqti tugagan yoki test yakunlangan. Natijani tekshiring.",
        409,
      );
  }
  let attempt = creating && !replay ? undefined : existing?.fields;
  if (!creating && (!attempt || !matchesAttempt(request, attempt)))
    return staleAttempt();

  // Sinxronlash va yo‘qolgan tasdiqni tekshirish boshqaruvni olmaydi.
  const confirmation = request.headers.get("X-Transfer-Revision");
  const transferring =
    !creating && attempt && attempt.deviceId?.stringValue !== device;
  const switching = !creating && attempt && !matchesWindow(request, attempt);
  if (transferring && existing && attempt) {
    if (!resuming || !windowId || !switching) return deviceChanged();
    const review = await reviewTransfer(
      existing,
      attemptDeadline(test, attempt),
      device,
      confirmation,
    );
    if (review) return review;
  } else if (confirmation !== null) {
    // Takror kelgan tasdiq hatto shu qurilmadagi yangi oynani almashtirmaydi.
    if (switching) return staleAttempt();
  } else if (switching && attempt) {
    if ((!resuming && !checkingFinish) || !windowId) return windowChanged();
    const previous = attempt.windowId?.stringValue;
    if (request.headers.get("X-Previous-Window") !== (previous ?? null))
      return windowChanged(previous);
  }

  const needContent = !preview && !syncing;
  const content = needContent
    ? (await readAttemptDocs(env, [`${root}/testContent/${testId}`]))?.[0].found
        ?.fields
    : undefined;
  if (needContent && !content) return readUnavailable();
  const questions = list(content?.questions).map((v) => v.mapValue!.fields!);

  if (!attempt) {
    if (analysisLocked(test)) {
      if (preview && existing)
        return Response.json({
          alreadyStarted: true,
          attemptId: attemptIdOf(existing.fields),
        });
      return fail(lockedMessage, 409);
    }
    const slots = await readAttemptDocs(
      env,
      [`${root}/permissions/${testId}_${uid}`],
      undefined,
      requestId ? testRow.readTime : undefined,
    );
    if (!slots) return readUnavailable();
    const slot = slots[0].found;
    const now = Date.now();
    const window = entryWindow(test, now);
    if (window === "invalid") return fail("Test jadvali noto‘g‘ri.", 409);
    const { permission, revision } = entry(
      testDoc,
      testId,
      uid,
      existing,
      slot,
      now,
      membershipId,
    );
    if (existing && !permission) {
      if (!preview) return staleAttempt();
      return Response.json({
        alreadyStarted: true,
        attemptId: attemptIdOf(existing.fields),
      });
    }
    if (!preview && request.headers.get("X-Start-Revision") !== revision)
      return staleAttempt();
    if (window === "scheduled") return fail("Test hali ochilmagan");
    if (!permission && window !== "open") return fail("Test yopilgan");
    const mode = permission ? "full" : timingMode(test);
    // Eski testlarda bitta sozlama ikkala tartibni ham boshqaradi.
    const legacy = test.shuffle?.booleanValue ?? true;
    const mixQuestions = test.shuffleQuestions?.booleanValue ?? legacy;
    const mixOptions = test.shuffleOptions?.booleanValue ?? legacy;
    if (preview) {
      if (permission) {
        const block = await readRegradeBlock(env, regradePath(root, testId));
        if (block) return fail(block.error, block.status);
      }
      const checkedAt = Date.now();
      const closesAt = test.closesAt.timestampValue!;
      const expiresAt = permission?.expiresAt.timestampValue;
      const entryRemainingMs = Date.parse(expiresAt ?? closesAt) - checkedAt;
      if (entryRemainingMs <= 0) return staleAttempt();
      // Kirish muddati va ishlash vaqti boshqa-boshqa. Shartlar uchun
      // savollar va javoblar kalitini o‘qimaymiz.
      return Response.json(
        {
          testId,
          groupId: test.groupId.stringValue,
          title: test.title.stringValue,
          testKind: testKindOf(test),
          questionCount: gradeRequirements(test).total,
          duration: Number(test.duration.integerValue),
          shuffleQuestions: mixQuestions,
          shuffleOptions: mixOptions,
          results: test.results?.stringValue ?? "afterClose",
          analysisMode: analysisModeOf(test),
          scorePolicy: scorePolicyOf(test),
          startRevision: revision,
          entryRemainingMs,
          availableMs: initialDeadline(test, mode, checkedAt) - checkedAt,
          timingMode: mode,
          closesAt,
          retake: permission?.type.stringValue === "retake",
          previousAttemptId: existing && attemptIdOf(existing.fields),
          permissionType: permission?.type.stringValue,
          permissionId: permission?.permissionId.stringValue,
          expiresAt,
        },
        { headers: { "Cache-Control": "private, no-store" } },
      );
    }

    const deadline = initialDeadline(test, mode, now);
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
            type: q.type,
            options: { arrayValue: { values: optionIds } },
          },
        },
      };
    });

    const workIndex = workClosures(test).length;
    const timing = {
      ...(workIndex && { workIndex: { integerValue: String(workIndex) } }),
      startedAt: { timestampValue: new Date(now).toISOString() },
      timingMode: text(mode),
      deadline: { timestampValue: new Date(deadline).toISOString() },
    };
    attempt = {
      attemptId: text(crypto.randomUUID()),
      ...(membershipId && { membershipId: text(membershipId) }),
      ...(requestId && {
        startRequestId: text(requestId),
        startRevision: text(revision),
      }),
      deviceId: text(device),
      ...(windowId && { windowId: text(windowId) }),
      testId: text(testId),
      groupId: test.groupId,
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
      !!permission,
    );
    // Bir xil tasdiq parallel kelganda tranzaksiyadan faqat bittasi o‘tadi.
    // Ikkinchisi yangi holatni qayta o‘qiydi, yozuvni takrorlamaydi.
    if (requestId && error?.status === 412)
      return openAttempt(request, env, uid, requestId, true);
    if (error) return error;
  }

  const attemptId = attemptIdOf(attempt);
  const deadline = attemptDeadline(test, attempt);
  let remaining = deadline - Date.now();
  if (attempt.status.stringValue !== "active" || remaining <= 0) {
    if (
      checkingFinish &&
      switching &&
      attempt.status.stringValue === "active" &&
      !gradingDue(test, attempt, Date.now())
    )
      return finishingResponse(test, attempt);
    if (replay) return fail("Urinish vaqti tugadi. Natijani tekshiring.", 409);
    return finishAttempt(request, env, uid, "expired", attemptId);
  }

  // Qurilma almashganda mahalliy javoblar uchun yangi belgi beramiz.
  // Shu qurilmada oynani almashtirish belgini o‘zgartirmaydi.
  const deviceSession = transferring
    ? windowId
    : attempt.deviceSession?.stringValue;
  if (
    !creating &&
    existing &&
    (switching ||
      attempt.deviceId?.stringValue !== device ||
      !attempt.attemptId)
  ) {
    const fields = {
      deviceId: text(device),
      attemptId: text(attemptId),
      ...(windowId && { windowId: text(windowId) }),
      ...(transferring &&
        deviceSession && { deviceSession: text(deviceSession) }),
    };
    const moved = await studentCommit(
      env,
      testDoc,
      uid,
      [
        {
          update: { name: path, fields },
          updateMask: { fieldPaths: Object.keys(fields) },
          currentDocument: { updateTime: existing.updateTime },
        },
      ],
      attempt.membershipId?.stringValue,
      deadline,
    );
    if (moved.status === 404) return fail("Test topilmadi", 404);
    if (checkingFinish && !moved.ok) return readUnavailable();
    if (!moved.ok)
      return moved.status === 409 ||
        moved.status === 400 ||
        moved.status === 412
        ? staleAttempt()
        : fail("Testni ochib bo'lmadi", 500);
    // Oynani almashtirishga ketgan vaqtni urinishga qo‘shmaymiz.
    remaining = deadline - Date.now();
    if (remaining <= 0)
      return finishAttempt(request, env, uid, "expired", attemptId);
  }

  const clock = {
    testId,
    attemptId,
    remaining,
    ...(checkingFinish && { windowId }),
  };
  const attemptVersion =
    syncing && !checkingFinish ? existing?.updateTime : undefined;
  // Versiya faqat javoblarni takror yubormaslik uchun. Vaqt, a’zolik va
  // qurilma har bir so‘rovda yuqorida qaytadan tekshiriladi.
  if (
    attemptVersion &&
    request.headers.get("X-Attempt-Version") === attemptVersion
  )
    return Response.json({ ...clock, attemptVersion });
  const snapshot = {
    ...clock,
    answerRevisions: answerRevisions(attempt),
    answers: Object.fromEntries(
      Object.entries(attempt.answers?.mapValue?.fields ?? {}).map(
        ([id, value]) => [id, list(value).map((v) => v.stringValue)],
      ),
    ),
  };
  if (syncing) return Response.json({ ...snapshot, attemptVersion });
  const byId = new Map(questions.map((q) => [q.id.stringValue!, q]));
  return Response.json({
    ...snapshot,
    windowId: windowId ?? undefined,
    deviceSession,
    attemptNumber: attemptNumberOf(attempt),
    scorePolicy: scorePolicyOf(test),
    ...(await studentScores(
      env,
      root,
      test,
      attempt,
      false,
      creating && !replay ? existing?.fields : undefined,
      replay ? testRow.readTime : undefined,
    )),
    title: test.title.stringValue,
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

type AnswerBody = {
  questionId?: unknown;
  optionIds?: unknown;
  baseRevision?: unknown;
  changeId?: unknown;
  supersedes?: unknown;
};

const validChangeId = (id: unknown): id is string =>
  typeof id === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
    id,
  );

export async function saveAnswer(
  request: Request,
  env: Env & ServiceEnv,
  uid: string,
) {
  const testId = new URL(request.url).searchParams.get("testId") ?? "";
  if (!/^[0-9a-f-]{36}$/.test(testId)) return fail("Test topilmadi", 404);

  const body = (await request.json().catch(() => null)) as AnswerBody | null;
  return writeAnswer(request, env, uid, testId, body);
}

async function writeAnswer(
  request: Request,
  env: Env & ServiceEnv,
  uid: string,
  testId: string,
  body: AnswerBody | null,
  retry?: { checkedAt: number; left: number },
): Promise<Response> {
  const questionId =
    typeof body?.questionId === "string" ? body.questionId : "";
  const optionIds = body?.optionIds;

  const root = `projects/${env.VITE_FIREBASE_PROJECT_ID}/databases/(default)/documents`;
  const name = `${root}/attempts/${testId}_${uid}`;
  const testName = `${root}/tests/${testId}`;
  const rows = await readAttemptDocs(env, [name, testName]);
  if (!rows) return readUnavailable();
  const doc = rows[0].found;
  const testDoc = effectiveTest(rows[1].found);
  if (testDoc?.fields.status.stringValue !== "published")
    return fail("Test topilmadi", 404);
  const test = testDoc.fields;
  if (
    !doc ||
    !isCurrentAttempt(doc, testDoc) ||
    !matchesAttempt(request, doc.fields)
  )
    return staleAttempt();
  const attempt = doc.fields;

  // Bir HTTP so‘rovi ichidagi qayta yozishda dastlabki tekshiruv vaqtini
  // saqlaymiz. Brauzerdan qayta kelgan so‘rov vaqtni yangidan tekshiradi.
  const checkedAt = retry?.checkedAt ?? Date.now();
  if (
    attempt.status.stringValue !== "active" ||
    answersClosed(test, attempt, checkedAt)
  ) {
    return fail("Vaqt tugagan, javob saqlanmadi", 410);
  }

  const denied = checkOwner(request, attempt);
  if (denied) return denied;

  const item = list(attempt.order).find(
    (v) => v.mapValue!.fields!.id.stringValue === questionId,
  );
  const allowed = list(item?.mapValue?.fields?.options).map(
    (v) => v.stringValue,
  );
  if (
    !item ||
    !Array.isArray(optionIds) ||
    optionIds.length > allowed.length ||
    !optionIds.every((id) => typeof id === "string" && allowed.includes(id)) ||
    new Set(optionIds).size !== optionIds.length
  ) {
    return fail("Javob noto'g'ri");
  }
  if (optionIds.length > 1) {
    let type = item.mapValue?.fields?.type?.stringValue;
    if (!type) {
      // Eski urinishlarda savol turi saqlanmagan. Bankdagi keyingi
      // tahrirlar o‘rniga aynan nashr qilingan nusxadan foydalanamiz.
      const content = await firestore(env, "batchGet", {
        documents: [root + "/testContent/" + testId],
        mask: { fieldPaths: ["questions"] },
      });
      if (!content.ok) return fail("Savol turini tekshirib bo‘lmadi.", 503);
      const [row] = (await content.json()) as { found?: Doc }[];
      type = list(row?.found?.fields.questions).find(
        (q) => q.mapValue?.fields?.id.stringValue === questionId,
      )?.mapValue?.fields?.type?.stringValue;
    }
    if (type === "single") return fail("Faqat bitta javobni tanlang.");
    if (type !== "multiple")
      return fail("Savol turini tekshirib bo‘lmadi.", 503);
  }

  const change = body?.changeId;
  const supersedes = body?.supersedes ?? [];
  if (
    (change !== undefined && !validChangeId(change)) ||
    !Array.isArray(supersedes) ||
    supersedes.length > 32 ||
    !supersedes.every(validChangeId) ||
    (supersedes.length && !change)
  )
    return fail("Javob versiyasi noto'g'ri");
  const current = answerRevisions(attempt)[questionId] ?? null;
  const ack = () => Response.json({ ok: true, revision: change ?? "legacy" });
  const conflict = () => (change ? changedAnswer() : staleAttempt());
  // Tasdiq yo'qolgan bo'lsa, ayni tanlovni qayta yozmasdan tasdiqlaymiz.
  if (current && (change ?? "legacy") === current) {
    const stored = list(attempt.answers.mapValue?.fields?.[questionId]);
    const same =
      stored.length === optionIds.length &&
      stored.every((value) => optionIds.includes(value.stringValue!));
    return studentCommit(
      env,
      testDoc,
      uid,
      same ? ack() : conflict(),
      attempt.membershipId?.stringValue,
    );
  }
  // Eski ochiq sahifa faqat hali javob berilmagan savolga yozishi mumkin.
  const matches =
    (body?.baseRevision ?? null) === current || supersedes.includes(current);
  if (!matches || (!change && current))
    return studentCommit(
      env,
      testDoc,
      uid,
      conflict(),
      attempt.membershipId?.stringValue,
    );

  const saved = await studentCommit(
    env,
    testDoc,
    uid,
    [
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
            ...(change && {
              answerRevisions: {
                mapValue: { fields: { [questionId]: text(change) } },
              },
            }),
          },
        },
        updateMask: {
          fieldPaths: [
            `answers.\`${questionId}\``,
            ...(change ? [`answerRevisions.\`${questionId}\``] : []),
          ],
        },
        currentDocument: { updateTime: doc.updateTime },
      },
    ],
    attempt.membershipId?.stringValue,
  );
  if (saved.status === 404) return fail("Test topilmadi", 404);
  // Hamma savollar bitta hujjatda. Boshqa savolning yozuvi ham updateTime
  // ni almashtiradi. Urinish, a’zolik va savol versiyasini qayta tekshiramiz.
  const preconditionFailed =
    saved.status === 412 ||
    (saved.status === 400 &&
      (
        (await saved.json().catch(() => null)) as {
          error?: { status?: string };
        } | null
      )?.error?.status === "FAILED_PRECONDITION");
  // Yopish aynan yozish vaqtiga to‘g‘ri kelsa, avval tekshirilgan javob
  // saqlanishi mumkin. Eski mijozda ham yuqoridagi bo‘sh savol sharti
  // har bir qayta urinishda tekshiriladi.
  if (saved.status === 409 || preconditionFailed) {
    const left = retry?.left ?? 2;
    if (left)
      return writeAnswer(request, env, uid, testId, body, {
        checkedAt,
        left: left - 1,
      });
    if (change) return changedAnswer();
  }
  if (!saved.ok) return fail("Javob saqlanmadi", 503);
  return ack();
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
  async function readResult(retry = false) {
    const rows = await readAttemptDocs(env, [
      `${root}/attempts/${testId}_${uid}`,
      `${root}/tests/${testId}`,
    ]);
    if (!rows) return readUnavailable();
    const [attemptRow, testRow] = rows;
    const attempt = attemptRow.found;
    const testDoc = effectiveTest(testRow.found);
    if (attempt && testDoc && !isCurrentAttempt(attempt, testDoc)) return;
    if (
      testDoc &&
      (retry ||
        (reason === "manual" &&
          attempt?.fields.status.stringValue === "submitted"))
    ) {
      const members = await readAttemptDocs(
        env,
        [memberPath(testDoc, uid)],
        ["status"],
        testRow.readTime,
      );
      if (!members) return readUnavailable();
      if (members[0].found?.fields.status?.stringValue !== "approved") return;
    }
    return {
      attempt,
      testDoc,
      readTime: testRow.readTime,
    };
  }
  const initial = await readResult();
  if (initial instanceof Response) return initial;
  if (!initial) return fail("Test topilmadi", 404);
  const attempt = initial.attempt;
  let testDoc = initial.testDoc;
  let readTime = initial.readTime;
  if (testDoc?.fields.status.stringValue !== "published")
    return fail("Urinish topilmadi", 404);
  if (!attempt || attemptIdOf(attempt.fields) !== expectedId)
    return staleAttempt();
  const test = testDoc.fields;

  let submitted = attempt.fields;

  if (attempt.fields.status.stringValue === "active") {
    const now = Date.now();
    const due = gradingDue(test, attempt.fields, now);
    if (reason === "manual") {
      const denied = checkOwner(request, attempt.fields);
      if (denied) return denied;
    }
    if (!due) {
      if (reason === "result" && !answersClosed(test, attempt.fields, now))
        return fail(
          now >= attemptDeadline(test, attempt.fields)
            ? "Oxirgi javoblar tekshirilmoqda. Birozdan so‘ng qayta tekshiring."
            : "Urinish hali yakunlanmagan. Ro'yxatni yangilang.",
        );
      if (reason === "expired") {
        const denied = checkOwner(request, attempt.fields);
        if (denied) return denied;
      }
      if (now >= attemptDeadline(test, attempt.fields)) {
        return finishingResponse(
          test,
          attempt.fields,
          reason === "expired" && new URL(request.url).searchParams.has("sync"),
        );
      }
      if (reason === "expired")
        return fail("Urinish muddati yangilandi. Davom eting.");
      if (reason === "manual") {
        const mismatch = await checkSubmittedAnswers(request, attempt.fields);
        if (mismatch) return mismatch;
      }
    }

    const saved = await saveGrade(
      env,
      testDoc,
      attempt,
      memberPath(testDoc, uid),
      due ? undefined : now,
    );
    if (saved === "review")
      return Response.json(
        {
          code: "GRADE_REVIEW",
          error:
            "Bahoni hisoblash uchun urinishni tekshirish kerak. O‘qituvchiga xabar bering.",
        },
        { status: 422 },
      );
    if (saved) {
      submitted = { ...attempt.fields, ...saved.fields };
      if (saved.updateTime) readTime = saved.updateTime;
    } else {
      // Boshqa so'rov aynan shu urinishni baholab ulgurgan bo'lishi mumkin.
      const latest = await readResult(true);
      if (latest instanceof Response) return latest;
      if (!latest) return fail("Test topilmadi", 404);
      const current = latest.attempt;
      if (!current || attemptIdOf(current.fields) !== expectedId)
        return staleAttempt();
      if (current.fields.status.stringValue !== "submitted")
        return fail("Yakunlanmadi, qayta urinib ko'ring", 503);
      submitted = current.fields;
      testDoc = latest.testDoc;
      readTime = latest.readTime;
      if (testDoc?.fields.status.stringValue !== "published")
        return fail("Test topilmadi", 404);
    }
  }

  submitted = currentGrade(testDoc.fields, submitted);
  if (!validGrade(testDoc.fields, submitted))
    return fail("Natija tayyor emas", 503);
  const waitingFor = await resultWait(
    env,
    testId,
    testDoc,
    { name: attempt.name, fields: submitted },
    snapshotTime(readTime),
  );
  const scores = await studentScores(
    env,
    root,
    testDoc.fields,
    submitted,
    !waitingFor,
    undefined,
    readTime,
  );
  return Response.json(
    studentResult(testId, testDoc.fields, submitted, scores, waitingFor),
  );
}
