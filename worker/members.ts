import { hasVisibleText } from "../src/shared/identity.ts";
import { groupActivity, type GroupActivity } from "./groupActivity";
import { pageKey, readPage, signPage } from "./pageToken";
import { attemptTimingFields, gradingTime } from "./timing";
import { isCurrentAttempt } from "./attemptId";
import { digest, readBatch } from "./questionUsage";
import { effectiveTest } from "./releaseRounds";
import { accountEvent, historyPage } from "./accountHistory";
import { studentProfiles, studentIdentity } from "./studentProfiles";
import { getAccessToken, type ServiceEnv } from "./google";
import {
  orderedDocuments,
  firestore,
  firestoreRows,
  type DocumentRow,
} from "./groups";
import { checkAccess, type Env } from "./auth";
import type { GradeDoc } from "./grades";
import { revokeGroupPermissions } from "./permissions";

const fail = (error: string, status = 400) =>
  Response.json({ error }, { status });

export function memberPath(test: GradeDoc, uid: string) {
  const root = test.name.slice(0, test.name.lastIndexOf("/tests/"));
  return `${root}/groups/${test.fields.groupId.stringValue}/members/${uid}`;
}

// Profil allaqachon kuzatiladi. Bildirish belgisi a’zolik bilan birga
// saqlanadi, lekin testga ruxsatni faqat a’zolik hujjati beradi.
export function membershipChange(
  root: string,
  uid: string,
  groupId: string,
  action: "join" | "approve" | "remove",
) {
  const change =
    action === "remove" ? "removeAllFromArray" : "appendMissingElements";
  return {
    update: {
      name: `${root}/users/${uid}`,
      fields: { membershipRevision: { stringValue: crypto.randomUUID() } },
    },
    updateMask: { fieldPaths: ["membershipRevision"] },
    currentDocument: { exists: true },
    updateTransforms: [
      {
        fieldPath: "groupIds",
        [change]: { values: [{ stringValue: groupId }] },
      },
    ],
  };
}

// A’zolik tekshiruv bilan yozuv orasida bekor qilinsa, tranzaksiya saqlanmaydi.
export async function studentCommit(
  env: Env & ServiceEnv,
  test: GradeDoc,
  uid: string,
  writes:
    | unknown[]
    | Response
    | {
        attemptPath: string;
        flagPath: string;
        fieldPaths: string[];
        prepare: (attempt?: GradeDoc, flag?: GradeDoc) => unknown[] | Response;
      },
  membershipId?: string,
  deadline?: number,
) {
  const member = memberPath(test, uid);
  const documents = [member, test.name];
  const fieldPaths = ["status", "membershipId"];
  // Boshqa hujjatga yoziladigan hodisa ham ayni urinishga tegishli bo‘lsin.
  if ("attemptPath" in writes) {
    documents.push(writes.attemptPath, writes.flagPath);
    fieldPaths.push(...writes.fieldPaths);
  }
  if (env.attemptSession) {
    documents.push(env.attemptSession.path);
    fieldPaths.push("sessionFloor", "role");
  }
  const read = await firestore(env, "batchGet", {
    documents,
    mask: { fieldPaths },
    newTransaction: { readWrite: {} },
  });
  if (!read.ok) return fail("A’zolikni tekshirib bo‘lmadi.", 503);
  const rows = (await read.json().catch(() => null)) as DocumentRow[] | null;
  const transaction = rows?.[0]?.transaction;
  if (!Array.isArray(rows) || !transaction)
    return fail("A’zolikni tekshirib bo‘lmadi.", 503);
  let committed = false;
  try {
    const checked = orderedDocuments(documents, rows);
    if (!checked) return fail("A’zolikni tekshirib bo‘lmadi.", 503);
    checkAccess(env.attemptSession, checked.at(-1)?.found);
    const [membership, current] = checked;
    if (
      membership.found?.fields.status?.stringValue !== "approved" ||
      current.found?.fields.status?.stringValue !== "published"
    )
      return fail("Test topilmadi", 404);
    // Test versiyasi ham yozuv sharti. 412 ichki xatosi yozuvchiga
    // shu so‘rov ichida jadval va a’zolikni qayta tekshirish imkonini beradi.
    if (current.found.updateTime !== test.updateTime)
      return fail(
        "Test o‘zgardi. Qayta urinib ko‘ring.",
        writes instanceof Response ? 503 : 412,
      );
    const withAttempt = "attemptPath" in writes;
    const period = withAttempt
      ? checked[2].found?.fields.membershipId?.stringValue
      : membershipId;
    if (membership.found.fields.membershipId?.stringValue !== period)
      return fail("Test topilmadi", 404);
    const changes = withAttempt
      ? writes.prepare(checked[2].found, checked[3].found)
      : writes;
    // Takroriy so'rovda ham a'zolik tekshiriladi, lekin javob qayta yozilmaydi.
    if (changes instanceof Response) return changes;
    if (deadline !== undefined && Date.now() >= deadline)
      return fail("Urinish vaqti tugadi.", 412);
    const res = await firestore(env, "commit", {
      transaction,
      writes: changes,
    });
    committed = res.ok;
    if (withAttempt && !committed)
      return fail("Hodisa saqlanmadi.", res.status === 409 ? 409 : 503);
    return res;
  } finally {
    if (!committed) await firestore(env, "rollback", { transaction });
  }
}

async function hasUnfinishedAttempt(
  env: Env & ServiceEnv,
  root: string,
  groupId: string,
  teacherId: string,
  activity: GroupActivity,
  transaction: string,
) {
  const fields = [
    "studentId",
    "teacherId",
    "testId",
    "status",
    "attemptId",
    ...attemptTimingFields,
  ];
  const rows = await activity("attempts", fields);
  const attempts = rows.map((document) => {
    if (document.fields.status?.stringValue !== "active") throw Error();
    return { document, path: "tests/" + document.fields.testId.stringValue };
  });
  const tests = await readBatch(
    env,
    attempts.map((a) => a.path),
    [
      "teacherId",
      "groupId",
      "status",
      "duration",
      "timingMode",
      "closesAt",
      "closedThrough",
      "earlierClosings",
      "workClosures",
      "scheduleBoundary",
    ],
    // Jadvalni kech saqlashda o‘quvchi taymeri bilan bir xil muddatni tekshiramiz.
    (doc) =>
      doc.fields.status?.stringValue === "published"
        ? effectiveTest(doc).fields
        : doc.fields,
    { transaction },
  );
  const now = Date.now();
  return attempts.some(({ document, path }) => {
    const test = tests.get(path);
    if (test?.groupId?.stringValue !== groupId) throw Error();
    if (
      test.status?.stringValue === "cancelled" ||
      test.status?.stringValue === "archived"
    )
      return false;
    if (
      test.teacherId?.stringValue !== teacherId ||
      test.status?.stringValue !== "published" ||
      !isCurrentAttempt(document, { name: root + "/" + path, fields: test })
    )
      throw Error();
    const end = gradingTime(test, document.fields);
    if (!Number.isFinite(end)) throw Error();
    return now < end;
  });
}

export async function handleMembers(
  request: Request,
  env: Env & ServiceEnv,
  teacherId: string,
  readTime?: string,
) {
  const groupId = new URL(request.url).searchParams.get("groupId") ?? "";
  if (!/^[0-9a-f-]{36}$/.test(groupId)) return fail("Guruh topilmadi", 404);

  const project = env.VITE_FIREBASE_PROJECT_ID;
  const root = `projects/${project}/databases/(default)/documents`;

  const groupPath = root + "/groups/" + groupId;
  const groupRows = await firestore(env, "batchGet", {
    documents: [groupPath],
    readTime,
  })
    .then(firestoreRows<DocumentRow & { readTime?: string }>)
    .catch(() => []);
  const group = orderedDocuments([groupPath], groupRows)?.[0];
  if (!group) return fail("Guruhni tekshirib bo‘lmadi.", 503);
  if (group.found?.fields.teacherId?.stringValue !== teacherId)
    return fail("Guruh topilmadi", 404);

  const events = groupPath + "/events";
  const params = new URL(request.url).searchParams;
  if (request.method === "GET" && !readTime && params.get("history") === "1") {
    return historyPage(env, events, params.get("cursor"), (fields) => {
      const actor = fields.actor.stringValue,
        uid = fields.uid.stringValue,
        action = fields.action.stringValue,
        at = fields.at.timestampValue,
        name = fields.name.stringValue;
      if (
        !actor ||
        !uid ||
        !name ||
        !["approve", "reject", "remove"].includes(action) ||
        !Number.isFinite(Date.parse(at))
      )
        throw Error();
      return { actor, uid, name, action, at };
    });
  }
  if (request.method === "GET") {
    type MemberDoc = {
      name: string;
      updateTime: string;
      fields: Record<string, { stringValue: string }>;
    };
    const documents: MemberDoc[] = [];
    // Reports still need the complete roster at their own snapshot.
    const paged = !readTime && params.get("page") === "1";
    const url = new URL(
      `https://firestore.googleapis.com/v1/${groupPath}/members`,
    );
    url.searchParams.set("pageSize", paged ? "25" : "300");
    let snapshot = readTime ?? groupRows[0]?.readTime;
    if (!snapshot) return fail("Guruhni tekshirib bo‘lmadi.", 503);
    const key = () => pageKey(env, "members", [teacherId, groupId]);
    if (paged) {
      // Pending applications precede approved members even on a large roster.
      url.searchParams.set("orderBy", "status desc, __name__ desc");
      const cursor = request.headers.get("X-Members-Page");
      if (cursor !== null) {
        const page = await readPage<{ readTime: string; token: string }>(
          await key(),
          Date.now(),
          cursor,
        );
        if (!page?.token)
          return fail("Ro‘yxat eskirdi. Yangilab, qayta urinib ko‘ring.", 409);
        snapshot = page.readTime;
        url.searchParams.set("pageToken", page.token);
      }
    }
    url.searchParams.set("readTime", snapshot);
    const headers = { Authorization: `Bearer ${await getAccessToken(env)}` };
    let next: string | undefined;
    while (true) {
      const response = await fetch(url.href, { headers });
      if (!response.ok) return fail("Ro'yxat olinmadi", 500);
      const page = (await response.json()) as {
        documents?: MemberDoc[];
        nextPageToken?: string;
      };
      if (
        (page.documents !== undefined && !Array.isArray(page.documents)) ||
        (page.nextPageToken !== undefined &&
          typeof page.nextPageToken !== "string")
      )
        return fail("Ro‘yxat to‘liq olinmadi.", 503);
      documents.push(...(page.documents ?? []));
      if (!page.nextPageToken) break;
      if (paged) {
        const cursor = { readTime: snapshot, token: page.nextPageToken };
        next = await signPage(await key(), cursor);
        break;
      }
      url.searchParams.set("pageToken", page.nextPageToken);
    }
    if (
      documents.some(
        (doc) =>
          !doc.name ||
          doc.name !== groupPath + "/members/" + doc.name.split("/").pop(),
      )
    )
      return fail("A’zolik manzili mos emas.", 503);
    const roster = documents
      .filter((doc) => doc.fields?.status?.stringValue !== "removed")
      .map((document) => ({
        revision: document.updateTime,
        membershipId: document.fields?.membershipId?.stringValue,
        uid: document.name.split("/").pop()!,
        name: hasVisibleText(document.fields?.name?.stringValue)
          ? document.fields.name.stringValue
          : "Ism aniqlanmadi",
        status: document.fields?.status?.stringValue,
      }));
    if (
      roster.some(
        (m) =>
          !m.uid || !m.revision || !["pending", "approved"].includes(m.status),
      )
    )
      return fail("A’zolik ma’lumotlari to‘liq emas.", 503);
    // The report loads identities only after it knows which page is visible.
    if (readTime) return Response.json(roster);
    const identity = await studentProfiles(
      env,
      roster.map((m) => m.uid),
      snapshot,
    ).catch(() => null);
    if (!identity) return fail("O‘quvchi profillari to‘liq olinmadi.", 503);
    const members = roster.map((m) => ({
      ...m,
      ...(identity(m.uid) ?? { profileUnavailable: true, login: "" }),
    }));
    return Response.json(paged ? { members, next } : members, {
      headers: { "Cache-Control": "private, no-store" },
    });
  }

  if (request.method !== "POST") return fail("Ruxsat etilmagan amal", 405);

  const body = (await request.json().catch(() => null)) as {
    uid?: unknown;
    action?: unknown;
    revision?: unknown;
    identity?: { name?: unknown; login?: unknown } | null;
  } | null;
  const uid = typeof body?.uid === "string" ? body.uid : "";
  const action = body?.action;
  if (
    !/^[A-Za-z0-9]{1,128}$/.test(uid) ||
    (action !== "reject" &&
      action !== "approve" &&
      action !== "remove" &&
      action !== "requestReset")
  ) {
    return fail("So'rov noto'g'ri");
  }

  const stale = () =>
    fail("A’zolik o‘zgardi. Ro‘yxatni yangilab, qayta tekshiring.", 409);
  const revision = body?.revision;
  if (typeof revision !== "string" || !revision || revision.length > 128)
    return stale();
  const member = `${root}/groups/${groupId}/members/${uid}`;

  const profile = root + "/users/" + uid;
  const eventId = await digest([uid, revision]);
  const event = events + "/" + eventId;
  const documents = [member, groupPath, profile];
  const membership = await firestore(env, "batchGet", {
    documents,
    newTransaction: { readWrite: {} },
  });
  if (!membership.ok) return fail("A’zolikni tekshirib bo‘lmadi.", 503);
  const rows = (await membership.json()) as {
    transaction?: string;
    found?: GradeDoc;
  }[];
  const transaction = rows[0]?.transaction;
  if (!transaction) return fail("A’zolikni tekshirib bo‘lmadi.", 503);
  let committed = false;
  try {
    if (!orderedDocuments(documents, rows))
      return fail("A’zolikni tekshirib bo‘lmadi.", 503);
    const get = (name: string) =>
      rows.find((row) => row.found?.name === name)?.found;
    const target = get(member);
    if (
      get(root + "/groups/" + groupId)?.fields.teacherId?.stringValue !==
      teacherId
    )
      return fail("O‘quvchi topilmadi.", 404);
    if (get(groupPath)?.fields.archived?.booleanValue)
      return fail("A’zolikni o‘zgartirish uchun guruhni tiklang.", 409);
    if (!target || target.updateTime !== revision) {
      // A retry may confirm its own decision only while its outcome still holds.
      if (
        action === "requestReset" ||
        (action === "approve"
          ? (target?.fields.membershipId ?? target?.fields.approvalId)
              ?.stringValue !== eventId
          : !!target)
      )
        return stale();
      const receipt = await firestore(env, "batchGet", {
        documents: [event],
        transaction,
      }).then(firestoreRows<DocumentRow>);
      const fields = orderedDocuments([event], receipt)?.[0].found?.fields;
      return fields?.actor?.stringValue === teacherId &&
        fields.uid?.stringValue === uid &&
        fields.action?.stringValue === action
        ? Response.json({ ok: true })
        : stale();
    }
    if (
      (action === "reject" &&
        target.fields.status?.stringValue !== "pending") ||
      (action === "remove" && target.fields.status?.stringValue !== "approved")
    )
      return stale();
    const user = get(profile);
    const identity = studentIdentity(user?.fields);
    if (body?.identity === null) {
      if (identity || (action !== "remove" && action !== "reject"))
        return stale();
    } else if (
      body?.identity !== undefined &&
      (!identity ||
        body.identity.name !== identity.name ||
        body.identity.login !== identity.login)
    )
      return stale();
    if (action === "requestReset") {
      if (
        target.fields.status?.stringValue !== "approved" ||
        user?.fields.role?.stringValue !== "student" ||
        !user.fields.login?.stringValue ||
        !identity ||
        (!body?.identity && identity.login !== target.fields.login?.stringValue)
      )
        return fail("Tasdiqlangan o‘quvchi topilmadi.", 404);
      // One notification per student, even across multiple teachers.
      const now = Date.now();
      if (Number(user.fields.resetRequestedAt?.integerValue) > now - 86400000)
        return Response.json({ ok: true });
      const saved = await firestore(env, "commit", {
        transaction,
        writes: [
          {
            update: {
              name: profile,
              fields: { resetRequestedAt: { integerValue: String(now) } },
            },
            updateMask: { fieldPaths: ["resetRequestedAt"] },
            currentDocument: { exists: true },
          },
          accountEvent(profile, teacherId, "requestReset").instant,
        ],
      });
      committed = saved.ok;
      return committed
        ? Response.json({ ok: true })
        : saved.status === 409
          ? stale()
          : fail("So‘rov saqlanmadi.", 503);
    }
    // Eski a’zolikdan qolgan ruxsatlar yangi arizaga o‘tmasin.
    // Takroriy tasdiqdan keyin berilgan yangi ruxsatlar saqlanadi.
    if (action === "approve") {
      if (!identity) return fail("O‘quvchi profilini tekshirib bo‘lmadi.", 409);
      const status = target.fields.status?.stringValue;
      if (status === "approved") return Response.json({ ok: true });
      if (status !== "pending") return fail("Ariza topilmadi.", 404);
    }
    const activity = await groupActivity(
      env,
      root,
      groupId,
      uid,
      transaction,
      get(groupPath)?.fields.scopedActivity?.booleanValue === true,
    );
    if (
      (action === "remove" || action === "approve") &&
      (await hasUnfinishedAttempt(
        env,
        root,
        groupId,
        teacherId,
        activity,
        transaction,
      ))
    )
      return Response.json(
        {
          code: "ACTIVE_ATTEMPT",
          error:
            action === "approve"
              ? "Oldingi a’zolikdagi urinish hali tugamagan. Yakunlangach arizani tasdiqlang."
              : "O‘quvchi shu guruhda test ishlayapti yoki oxirgi javoblari saqlanmoqda. Urinish yakunlangach qayta urinib ko‘ring.",
        },
        { status: 409 },
      );
    const change =
      action === "approve" && identity
        ? {
            update: {
              name: member,
              fields: {
                status: { stringValue: "approved" },
                membershipId: { stringValue: eventId },
                name: { stringValue: identity.name },
                login: { stringValue: identity.login },
              },
            },
            updateMask: {
              fieldPaths: ["status", "name", "login", "membershipId"],
            },
            currentDocument: { exists: true },
          }
        : { delete: member, currentDocument: { exists: true } };
    const effect = action === "reject" ? "remove" : action;
    const revoke = await revokeGroupPermissions(
      env,
      root,
      groupId,
      teacherId,
      uid,
      transaction,
      activity,
      effect,
    );
    const saved = await firestore(env, "commit", {
      transaction,
      writes: [
        change,
        ...(user?.fields.role?.stringValue === "student"
          ? [membershipChange(root, uid, groupId, effect)]
          : []),
        ...revoke,
        {
          update: {
            name: event,
            fields: {
              actor: { stringValue: teacherId },
              uid: { stringValue: uid },
              action: { stringValue: action },
              name: {
                stringValue:
                  identity?.name || target.fields.name?.stringValue || uid,
              },
              at: { timestampValue: new Date(Date.now()).toISOString() },
            },
          },
          currentDocument: { exists: false },
        },
      ],
    });
    committed = saved.ok;
    if (!committed)
      return fail(
        "Guruhni yangilab qayta urinib ko‘ring.",
        saved.status === 409 ? 409 : 503,
      );
    return Response.json({ ok: true });
  } catch {
    return fail("A’zolik va ruxsatlarni yangilab bo‘lmadi.", 503);
  } finally {
    if (!committed) await firestore(env, "rollback", { transaction });
  }
}
