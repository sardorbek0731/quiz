import { getAccessToken, type ServiceEnv } from "./google";
import { firestore } from "./groups";
import type { Env } from "./auth";
import type { GradeDoc } from "./grades";
import { revokeGroupPermissions } from "./permissions";

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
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

type StudentRow = {
  found?: GradeDoc;
  missing?: string;
  transaction?: string;
  readTime?: string;
};

// Faqat aniq "missing" hujjat yo‘qligini bildiradi. Chala javob 404 yoki
// 412 ga aylansa, o‘quvchi oynasi tasdiqlanmagan tanlovni o‘chiradi.
export function orderedStudentRows(documents: string[], rows: StudentRow[]) {
  const pending = new Set(documents);
  const byName = new Map<string, StudentRow>();
  for (const row of rows) {
    if (!row || typeof row !== "object" || "error" in row) return;
    // Tranzaksiya raqami birinchi qatorda alohida kelishi mumkin.
    if (row === rows[0] && row.transaction && !row.found && !row.missing)
      continue;
    const name = row.found?.name ?? row.missing;
    if (!name || (row.found && row.missing) || !pending.delete(name)) return;
    byName.set(name, row);
  }
  if (pending.size) return;
  return documents.map((name) => byName.get(name)!);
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
  const read = await firestore(env, "batchGet", {
    documents,
    mask: { fieldPaths },
    newTransaction: { readWrite: {} },
  });
  if (!read.ok) return fail("A’zolikni tekshirib bo‘lmadi.", 503);
  const rows = (await read.json().catch(() => null)) as StudentRow[] | null;
  const transaction = rows?.[0]?.transaction;
  if (!Array.isArray(rows) || !transaction)
    return fail("A’zolikni tekshirib bo‘lmadi.", 503);
  let committed = false;
  try {
    const checked = orderedStudentRows(documents, rows);
    if (!checked) return fail("A’zolikni tekshirib bo‘lmadi.", 503);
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
  const uid = String(body?.uid ?? "");
  const action = body?.action;
  if (
    !/^[A-Za-z0-9]{1,128}$/.test(uid) ||
    (action !== "approve" && action !== "remove" && action !== "password")
  ) {
    return fail("So'rov noto'g'ri");
  }

  const stale = () =>
    fail("A’zolik o‘zgardi. Ro‘yxatni yangilab, qayta tekshiring.", 409);
  const revision = body?.revision;
  if (typeof revision !== "string" || !revision) return stale();
  if (action === "password") {
    const target = await read(`groups/${groupId}/members/${uid}`);
    if (target?.fields.status.stringValue !== "approved")
      return fail("O'quvchi topilmadi", 404);

    if (target.updateTime !== revision) return stale();
    const password = Array.from(
      crypto.getRandomValues(new Uint8Array(10)),
      (b) => ALPHABET[b % 32],
    ).join("");

    const updated = await fetch(
      `https://identitytoolkit.googleapis.com/v1/projects/${project}/accounts:update`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${await getAccessToken(env)}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ localId: uid, password }),
      },
    );
    if (!updated.ok) return fail("Parol yangilanmadi", 500);
    return Response.json({ password });
  }

  const member = `${root}/groups/${groupId}/members/${uid}`;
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

  const membership = await firestore(env, "batchGet", {
    documents: [member, root + "/groups/" + groupId],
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
    // Eski a’zolikdan qolgan ruxsatlar yangi arizaga o‘tmasin.
    // Takroriy tasdiqdan keyin berilgan yangi ruxsatlar saqlanadi.
    if (action === "approve") {
      const status = target.fields.status?.stringValue;
      if (status === "approved") return Response.json({ ok: true });
      if (status !== "pending") return fail("Ariza topilmadi.", 404);
    }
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
