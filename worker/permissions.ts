import type { Env } from "./auth";
import type { ServiceEnv } from "./google";
import { orderedDocuments, firestore, firestoreRows } from "./groups";
import { attemptIdOf, isCurrentAttempt, staleAttempt } from "./attemptId";
import { isId, validTime } from "./draft";
import {
  analysisLocked,
  analysisModeOf,
  lockedMessage,
} from "./analysisPolicy";
import { regradeBlock, regradePath } from "./regradeGuard";
import {
  currentGrade,
  validGrade,
  type GradeDoc as Doc,
  type GradeFields as Fields,
} from "./grades";
import { usageGate, exposureError, readUsageDocs } from "./questionUsage";

const text = (stringValue: string) => ({ stringValue });
const time = (ms: number) => ({ timestampValue: new Date(ms).toISOString() });
const fail = (error: string, status = 400) =>
  Response.json({ error }, { status });

export function permissionType(
  test: Fields,
  attempt: Fields | undefined,
  now: number,
) {
  if (
    test.status.stringValue !== "published" ||
    test.archive ||
    analysisLocked(test) ||
    !(now >= Date.parse(test.opensAt.timestampValue!))
  )
    return;
  if (!attempt)
    return now >= Date.parse(test.closesAt.timestampValue!)
      ? "makeup"
      : undefined;
  const grade = currentGrade(test, attempt);
  if (validGrade(test, grade)) return "retake";
}

export const legacyPermissionId = (testId: string, uid: string) =>
  "legacy-" + testId + "_" + uid;

// Eski ruxsat boshlangandan keyin o‘chirilmagan. Uni ikkinchi marta ishlatmaymiz.
export function permissionState(
  fields: Fields,
  testId: string,
  uid: string,
  attempt: Fields | undefined,
  now: number,
  test?: Fields,
): Fields {
  const legacy =
    !fields.permissionId?.stringValue && !fields.status?.stringValue;
  const id =
    fields.permissionId?.stringValue ?? legacyPermissionId(testId, uid);
  const expiresAt = fields.expiresAt?.timestampValue;
  let status = fields.status?.stringValue;
  if (legacy) status = attempt ? "used" : "available";
  if (status === "available") {
    const cancelled = test?.status?.stringValue === "cancelled";
    const at = cancelled
      ? Date.parse(test.cancelledAt?.timestampValue ?? "")
      : now;
    if (cancelled && (!Number.isFinite(at) || at < Date.parse(expiresAt ?? "")))
      status = "cancelled";
    else if (!(at < Date.parse(expiresAt ?? ""))) status = "expired";
  }
  return {
    ...fields,
    testId: fields.testId ?? text(testId),
    studentId: fields.studentId ?? text(uid),
    permissionId: text(id),
    status: text(status ?? "expired"),
    type: fields.type ?? text("retake"),
    ...(legacy &&
      attempt && {
        attemptId: text(attemptIdOf(attempt)),
        usedAt: attempt.startedAt,
      }),
  };
}

export function usablePermission(
  test: Fields,
  testId: string,
  uid: string,
  attempt: Fields | undefined,
  fields: Fields | undefined,
  now: number,
  membershipId?: string,
) {
  if (
    !fields ||
    fields.membershipId?.stringValue !== membershipId ||
    test.archive ||
    test.status?.stringValue === "cancelled" ||
    analysisLocked(test) ||
    !(now >= Date.parse(test.opensAt.timestampValue!))
  )
    return;
  const p = permissionState(fields, testId, uid, attempt, now);
  if (
    p.status.stringValue !== "available" ||
    p.studentId.stringValue !== uid ||
    p.testId.stringValue !== testId
  )
    return;
  if (!fields.permissionId?.stringValue && !fields.status?.stringValue)
    return p;
  const type = permissionType(test, attempt, now);
  if (
    !type ||
    type !== p.type.stringValue ||
    (attempt && p.forAttemptId?.stringValue !== attemptIdOf(attempt))
  )
    return;
  return p;
}

export function permissionInfo(p: Fields) {
  return {
    permissionId: p.permissionId.stringValue,
    type: p.type.stringValue,
    reason: p.reason?.stringValue,
    status: p.status.stringValue,
    grantedAt: p.grantedAt?.timestampValue,
    grantedBy: p.grantedBy?.stringValue,
    expiresAt: p.expiresAt.timestampValue,
    usedAt: p.usedAt?.timestampValue,
    attemptId: p.attemptId?.stringValue,
    revokedAt: p.revokedAt?.timestampValue,
    revokedBy: p.revokedBy?.stringValue,
    revokeReason: p.revokeReason?.stringValue,
  };
}

// Ruxsat muddati hujjatga yozmasdan ham tugashi mumkin.
export function permissionRevision(slot: Doc, status?: string) {
  return [slot.name.split("/").pop(), slot.updateTime, status].join("|");
}

export function permissionSummary(
  slot: Doc,
  permission: ReturnType<typeof permissionInfo>,
) {
  const { permissionId, status } = permission;
  return {
    permission: status === "available" ? permission : { permissionId, status },
    permissionRevision: permissionRevision(slot, status),
  };
}

// Yozuv saqlangach, umumiy natijalarni qayta hisoblash kerakligini tekshiramiz.
// Bu o‘qishdagi uzilish muvaffaqiyatli yozuvni bekor qilmaydi.
async function permissionUpdate(
  env: Env & ServiceEnv,
  root: string,
  test: Doc,
  slotName: string,
  fields: Fields,
  attempt: Fields | undefined,
  snapshot: string,
) {
  const [readTime, version] = snapshot.split("|");
  const since = Date.parse(readTime);
  const close = Date.parse(test.fields.closesAt.timestampValue!);
  if (
    version !== test.updateTime ||
    !Number.isFinite(since) ||
    !Number.isFinite(close)
  )
    return;
  const id = test.name.split("/").pop()!;
  const changes = root + "/attemptChanges/" + id;
  const job = regradePath(root, id);
  const manual = test.fields.results?.stringValue === "manual";
  const response = await firestore(env, "batchGet", {
    documents: [test.name, slotName, changes, ...(manual ? [job] : [])],
    mask: { fieldPaths: ["status", "permissionId"] },
  });
  if (!response.ok) return;
  const rows = (await response.json()) as {
    found?: Doc;
    missing?: string;
    readTime?: string;
  }[];
  const get = (name: string) => rows.find((r) => r.found?.name === name)?.found;
  const checkedAt = Date.parse(rows[0]?.readTime ?? "");
  // Hisobotda faol urinish bo‘lmagan. Yangi urinishni, jumladan boshqa
  // o‘quvchinikini ham, attemptChanges orqali aniqlaymiz.
  const attemptsUnchanged =
    rows.some((r) => r.missing === changes) ||
    Date.parse(get(changes)?.updateTime ?? "") < since;
  if (
    !(checkedAt >= since) ||
    !attemptsUnchanged ||
    get(test.name)?.updateTime !== test.updateTime ||
    (since < close && checkedAt >= close) ||
    (analysisModeOf(test.fields) !== "closed" && checkedAt >= close) ||
    (manual && regradeBlock(rows, job))
  )
    return;

  // O‘quvchi saqlangan ruxsatni shu orada ishlatgan bo‘lishi mumkin.
  const slot = get(slotName);
  if (
    !slot?.updateTime ||
    slot.fields.permissionId?.stringValue !== fields.permissionId.stringValue ||
    slot.fields.status?.stringValue !== fields.status.stringValue ||
    (fields.status.stringValue === "available" &&
      !(checkedAt < Date.parse(fields.expiresAt.timestampValue!)))
  )
    return;
  return {
    ...permissionSummary(slot, permissionInfo(fields)),
    checkedAt,
    canGrant:
      fields.status.stringValue === "revoked"
        ? permissionType(test.fields, attempt, checkedAt)
        : undefined,
  };
}

function deadline(body: Record<string, unknown>, now: number) {
  if (body.expiresAt !== undefined) {
    if (
      body.hours !== undefined ||
      typeof body.expiresAt !== "string" ||
      !validTime(body.expiresAt)
    )
      return;
    return Date.parse(body.expiresAt);
  }
  const hours = body.hours === undefined ? 24 : body.hours;
  if (typeof hours === "number" && [1, 3, 6, 12, 24, 48].includes(hours))
    return now + hours * 3600000;
}

const permissionChange = (root: string, testId: string) => ({
  update: {
    name: root + "/permissionChanges/" + testId,
    fields: { revision: text(crypto.randomUUID()) },
  },
});

export async function revokeGroupPermissions(
  env: Env & ServiceEnv,
  root: string,
  groupId: string,
  teacherId: string,
  uid: string,
  transaction: string,
  action: "remove" | "approve",
) {
  const response = await firestore(env, "runQuery", {
    transaction,
    structuredQuery: {
      from: [{ collectionId: "permissions" }],
      where: {
        fieldFilter: {
          field: { fieldPath: "studentId" },
          op: "EQUAL",
          value: text(uid),
        },
      },
    },
  });
  if (!response.ok) throw new Error("Ruxsatlar tekshirilmadi.");
  const now = Date.now();
  const rows = await firestoreRows<{ document?: Doc }>(response);
  const slots = rows.flatMap(({ document }) => {
    const id = document?.fields.testId?.stringValue;
    if (
      !document ||
      !id ||
      !isId(id) ||
      document.name !== root + "/permissions/" + id + "_" + uid
    )
      return [];
    const slot = permissionState(document.fields, id, uid, undefined, now);
    return slot.status.stringValue === "available"
      ? [{ id, document, slot }]
      : [];
  });
  const tests = await readUsageDocs(
    env,
    slots.map(({ id }) => "tests/" + id),
    ["groupId", "teacherId", "status", "archive"],
    { transaction },
  );
  const matching = slots.filter(({ id }) => {
    const test = tests.get("tests/" + id);
    return (
      test?.groupId?.stringValue === groupId &&
      !test.archive &&
      test.status?.stringValue !== "cancelled" &&
      test.teacherId?.stringValue === teacherId
    );
  });
  // Eski ruxsatda foydalanilganini faqat urinish mavjudligidan bilamiz.
  const legacy = matching.filter(
    ({ document }) => !document.fields.permissionId,
  );
  const used = await readUsageDocs(
    env,
    legacy.map(({ id }) => "attempts/" + id + "_" + uid),
    ["status"],
    { transaction },
  );
  return matching.flatMap(({ id, document, slot }) => {
    if (used.has("attempts/" + id + "_" + uid)) return [];
    return [
      {
        update: {
          name: document.name,
          fields: {
            ...slot,
            status: text("revoked"),
            revokedAt: time(now),
            revokedBy: text("system"),
            revokeReason: text(
              action === "remove"
                ? "O‘quvchi guruhdan chiqarildi."
                : "Qayta a’zo bo‘lganda avvalgi ruxsat bekor qilindi.",
            ),
          },
        },
        currentDocument: { updateTime: document.updateTime },
      },
      permissionChange(root, id),
    ];
  });
}

export async function changePermission(
  request: Request,
  env: Env & ServiceEnv,
  test: Doc,
  testId: string,
  uid: string,
  teacherId: string,
) {
  if (test.fields.status.stringValue !== "published")
    return fail("Test faol emas.");
  if (!/^[A-Za-z0-9]{1,128}$/.test(uid))
    return fail("O‘quvchi topilmadi.", 404);
  const body = (await request.json().catch(() => null)) as Record<
    string,
    unknown
  > | null;
  const reason = typeof body?.reason === "string" ? body.reason.trim() : "";
  if (!body || !reason || reason.length > 500)
    return fail("Sababini yozing. Ko‘pi bilan 500 ta belgi kiriting.");
  const root = `projects/${env.VITE_FIREBASE_PROJECT_ID}/databases/(default)/documents`;
  const memberName = `${root}/groups/${test.fields.groupId.stringValue}/members/${uid}`;
  const attemptName = `${root}/attempts/${testId}_${uid}`;
  const name = `${root}/permissions/${testId}_${uid}`;
  const documents = [
    test.name,
    memberName,
    attemptName,
    name,
    usageGate(root, teacherId),
  ];
  const response = await firestore(env, "batchGet", {
    documents,
    newTransaction: { readWrite: {} },
  });
  if (!response.ok) return fail("Ruxsatni tekshirib bo‘lmadi.", 503);
  const rows = (await response.json()) as {
    found?: Doc;
    transaction?: string;
  }[];
  const transaction = rows[0]?.transaction;
  if (!transaction) return fail("Ruxsatni tekshirib bo‘lmadi.", 503);
  let committed = false;
  try {
    if (!orderedDocuments(documents, rows))
      return fail("Ruxsatni tekshirib bo‘lmadi.", 503);
    const get = (key: string) => rows.find((r) => r.found?.name === key)?.found;
    if (
      get(test.name)?.updateTime !== test.updateTime ||
      test.fields.teacherId.stringValue !== teacherId
    )
      return staleAttempt();
    // Avvalgi versiyada guruhdan chiqarilgach qolib ketgan ruxsatni
    // yangi ariza kutilayotganida ham faqat bekor qilish mumkin.
    const member = get(memberName);
    const orphan =
      (!member || member.fields.status?.stringValue === "pending") &&
      body.action === "revoke" &&
      get(name);
    if (!orphan && member?.fields.status?.stringValue !== "approved")
      return fail("O‘quvchi topilmadi.", 404);
    const membershipId = member?.fields.membershipId?.stringValue;
    if (
      body.action === "grant" &&
      request.headers.get("X-Membership-Id") !== (membershipId ?? null)
    )
      return staleAttempt();
    const doc = get(attemptName);
    // Hisobot mos kelmagan urinish ID sini bermaydi. Bunday holatda ham
    // aynan ko‘rsatilgan ruxsatni bekor qilish mumkin.
    const attempt = doc && isCurrentAttempt(doc, test) ? doc.fields : undefined;
    if (body.action === "grant" && doc && !attempt)
      return fail("Avval urinish ma’lumotlarini tekshiring.", 409);
    const target = attempt ? attemptIdOf(attempt) : "none";
    if (request.headers.get("X-Attempt-Id") !== target) return staleAttempt();
    const now = Date.now();
    const slot = get(name);
    const previous =
      slot && permissionState(slot.fields, testId, uid, attempt, now);
    if (
      (body.permissionId ?? null) !==
      (previous?.permissionId.stringValue ?? null)
    )
      return staleAttempt();
    const writes: unknown[] = [];
    let fields: Fields;
    if (body.action === "revoke") {
      if (previous?.status.stringValue !== "available")
        return fail(
          "Faqat foydalanilmagan, muddati tugamagan ruxsatni bekor qilish mumkin.",
          409,
        );
      fields = {
        ...previous,
        status: text("revoked"),
        revokedAt: time(now),
        revokedBy: text(teacherId),
        revokeReason: text(reason),
      };
    } else if (body.action === "grant") {
      if (analysisLocked(test.fields)) return fail(lockedMessage, 409);
      if (previous?.status.stringValue === "available")
        return fail("Bu o‘quvchida amaldagi ruxsat bor.", 409);
      const type = permissionType(test.fields, attempt, now);
      if (!type || body.type !== type)
        return fail(
          attempt
            ? "Qayta ishlash uchun oldingi urinish baholangan bo‘lishi kerak."
            : "Kechikib topshirishga testga kirish yopilgach ruxsat beriladi.",
        );
      const end = deadline(body, now);
      if (!end || end <= now)
        return fail("Ruxsat tugashi uchun kelajakdagi vaqtni tanlang.");
      const blocked = await exposureError(env, test, transaction, "grant");
      if (blocked) return blocked;
      fields = {
        permissionId: text(crypto.randomUUID()),
        ...(membershipId && { membershipId: text(membershipId) }),
        testId: text(testId),
        studentId: text(uid),
        type: text(type),
        ...(attempt && { forAttemptId: text(target) }),
        reason: text(reason),
        status: text("available"),
        grantedBy: text(teacherId),
        grantedAt: time(now),
        expiresAt: time(end),
      };
      if (previous)
        writes.push({
          update: {
            name:
              root + "/permissionHistory/" + previous.permissionId.stringValue,
            fields: previous,
          },
          currentDocument: { exists: false },
        });
    } else return fail("Ruxsat amali noto‘g‘ri.");
    // A’zoni chiqarish bilan bir vaqtda ruxsat berilmasin. Bekor qilishni
    // ham faqat tegishli o‘quvchining paneli sezishi kerak.
    if (member?.fields.status?.stringValue === "approved")
      writes.push({
        update: {
          name: memberName,
          fields: { permissionRevision: text(crypto.randomUUID()) },
        },
        updateMask: { fieldPaths: ["permissionRevision"] },
        currentDocument: { updateTime: member.updateTime },
      });
    writes.push({
      update: { name, fields },
      currentDocument: slot
        ? { updateTime: slot.updateTime }
        : { exists: false },
    });
    // Tahlilni ochish tranzaksiyasi yangi ruxsat qo‘shilganini ham payqaydi.
    writes.push(permissionChange(root, testId));
    const saved = await firestore(env, "commit", { transaction, writes });
    committed = saved.ok;
    if (saved.status === 409 || saved.status === 400) return staleAttempt();
    if (!saved.ok) return fail("Ruxsat saqlanmadi, qayta urinib ko‘ring.", 503);
    const snapshot = request.headers.get("X-Results-Snapshot");
    const update =
      snapshot && !orphan && (!doc || attempt)
        ? await permissionUpdate(
            env,
            root,
            test,
            name,
            fields,
            attempt,
            snapshot,
          ).catch(() => undefined)
        : undefined;
    return Response.json({
      ok: true,
      permission: permissionInfo(fields),
      update,
    });
  } finally {
    if (!committed) await firestore(env, "rollback", { transaction });
  }
}
