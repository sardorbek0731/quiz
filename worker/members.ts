import { getAccessToken, type ServiceEnv } from "./google";
import { orderedDocuments, firestore, type DocumentRow } from "./groups";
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
    action === "join" ? "appendMissingElements" : "removeAllFromArray";
  return {
    update: {
      name: `${root}/users/${uid}`,
      fields: { membershipRevision: { stringValue: crypto.randomUUID() } },
    },
    updateMask: { fieldPaths: ["membershipRevision"] },
    currentDocument: { exists: true },
    ...(action !== "approve" && {
      updateTransforms: [
        {
          fieldPath: "groupIds",
          [change]: { values: [{ stringValue: groupId }] },
        },
      ],
    }),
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
  deadline?: number,
) {
  const member = memberPath(test, uid);
  const documents = [member, test.name];
  const fieldPaths = ["status"];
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

  async function read(path: string) {
    const response = await firestore(env, "batchGet", {
      documents: [`${root}/${path}`],
      readTime,
    });
    if (!response.ok) throw new Error("Firestore o'qilmadi");
    const [row] = (await response.json()) as {
      found?: GradeDoc;
    }[];
    return row.found;
  }

  // Guruh shu o'qituvchinikimi?
  const group = await read(`groups/${groupId}`);
  if (group?.fields.teacherId.stringValue !== teacherId)
    return fail("Guruh topilmadi", 404);

  if (request.method === "GET") {
    type MemberDoc = {
      name: string;
      updateTime: string;
      fields: Record<string, { stringValue: string }>;
    };
    const documents: MemberDoc[] = [];
    const url = new URL(
      `https://firestore.googleapis.com/v1/${root}/groups/${groupId}/members?pageSize=300`,
    );
    if (readTime) url.searchParams.set("readTime", readTime);
    const headers = { Authorization: `Bearer ${await getAccessToken(env)}` };
    while (true) {
      const response = await fetch(url.href, { headers });
      if (!response.ok) return fail("Ro'yxat olinmadi", 500);
      const page = (await response.json()) as {
        documents?: MemberDoc[];
        nextPageToken?: string;
      };
      documents.push(...(page.documents ?? []));
      if (!page.nextPageToken) break;
      url.searchParams.set("pageToken", page.nextPageToken);
    }
    return Response.json(
      documents.map((document) => ({
        revision: document.updateTime,
        uid: document.name.split("/").pop(),
        name: document.fields.name.stringValue,
        login: document.fields.login.stringValue,
        status: document.fields.status.stringValue,
      })),
    );
  }

  if (request.method !== "POST") return fail("Ruxsat etilmagan amal", 405);

  const body = (await request.json().catch(() => null)) as {
    uid?: unknown;
    action?: unknown;
    revision?: unknown;
  } | null;
  const uid = typeof body?.uid === "string" ? body.uid : "";
  const action = body?.action;
  if (
    !/^[A-Za-z0-9]{1,128}$/.test(uid) ||
    (action !== "approve" && action !== "remove" && action !== "requestReset")
  ) {
    return fail("So'rov noto'g'ri");
  }

  const stale = () =>
    fail("A’zolik o‘zgardi. Ro‘yxatni yangilab, qayta tekshiring.", 409);
  const revision = body?.revision;
  if (typeof revision !== "string" || !revision) return stale();
  const member = `${root}/groups/${groupId}/members/${uid}`;

  const documents = [member, root + "/groups/" + groupId];
  const profile = root + "/users/" + uid;
  if (action === "requestReset") documents.push(profile);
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
      !target ||
      get(root + "/groups/" + groupId)?.fields.teacherId?.stringValue !==
        teacherId
    )
      return fail("O‘quvchi topilmadi.", 404);
    if (target.updateTime !== revision) return stale();
    if (action === "requestReset") {
      const user = get(profile);
      if (
        target.fields.status?.stringValue !== "approved" ||
        user?.fields.role?.stringValue !== "student" ||
        !user.fields.login?.stringValue ||
        user.fields.login.stringValue !== target.fields.login?.stringValue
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
      const status = target.fields.status?.stringValue;
      if (status === "approved") return Response.json({ ok: true });
      if (status !== "pending") return fail("Ariza topilmadi.", 404);
    }
    const change =
      action === "approve"
        ? {
            update: {
              name: member,
              fields: { status: { stringValue: "approved" } },
            },
            updateMask: { fieldPaths: ["status"] },
            currentDocument: { exists: true },
          }
        : { delete: member, currentDocument: { exists: true } };
    const revoke = await revokeGroupPermissions(
      env,
      root,
      groupId,
      teacherId,
      uid,
      transaction,
      action,
    );
    const saved = await firestore(env, "commit", {
      transaction,
      writes: [change, membershipChange(root, uid, groupId, action), ...revoke],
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
