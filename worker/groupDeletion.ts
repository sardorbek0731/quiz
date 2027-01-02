import type { Env } from "./auth";
import type { ServiceEnv } from "./google";
import {
  rootOf,
  firestore,
  firestoreRows,
  orderedDocuments,
  writeConflict,
  type DocumentRow,
} from "./groups";
import { isId } from "./draft";

type Database = Env & ServiceEnv;
const fail = (error: string, status: number) =>
  Response.json({ error }, { status });

// A parent's deletion does not remove its subcollections. Check each dependency
// in the deletion transaction without downloading profiles, questions or grades.
async function blocker(env: Database, id: string, transaction: string) {
  async function exists(collectionId: string, nested = false) {
    const profile = collectionId === "users";
    const response = await firestore(
      env,
      "runQuery",
      {
        transaction,
        structuredQuery: {
          from: [{ collectionId }],
          select: { fields: [{ fieldPath: "__name__" }] },
          limit: 1,
          ...(!nested && {
            where: {
              fieldFilter: {
                field: { fieldPath: profile ? "groupIds" : "groupId" },
                op: profile ? "ARRAY_CONTAINS" : "EQUAL",
                value: { stringValue: id },
              },
            },
          }),
        },
      },
      undefined,
      nested ? "/groups/" + id : "",
    );
    const rows = await firestoreRows<{
      document?: { name: string };
      readTime?: string;
    }>(response);
    if (rows.some((r) => r.document?.name)) return true;
    if (
      !rows.length ||
      rows.some(
        (r) =>
          r.document !== undefined ||
          !Number.isFinite(Date.parse(r.readTime ?? "")),
      )
    )
      throw Error();
    return false;
  }
  if (await exists("members", true))
    return "Guruhda a’zolar yoki arizalar bor.";
  if (await exists("tests")) return "Guruhga test yoki qoralama bog‘langan.";
  if ((await exists("events", true)) || (await exists("groupApplications")))
    return "Guruhda a’zolik tarixi bor.";
  if (await exists("users")) return "Guruh o‘quvchi profiliga bog‘langan.";
  if ((await exists("attempts")) || (await exists("permissions")))
    return "Guruhda urinish yoki ruxsat tarixi bor.";
}

export async function deleteGroup(
  request: Request,
  env: Database,
  teacherId: string,
) {
  const id = new URL(request.url).searchParams.get("id") ?? "";
  const body = (await request.json().catch(() => null)) as Record<
    string,
    unknown
  > | null;
  const code = body?.expectedCode,
    revision = body?.revision,
    key = body?.requestId;
  if (
    !isId(id) ||
    typeof code !== "string" ||
    !/^[A-Z2-9]{6}$/.test(code) ||
    typeof revision !== "number" ||
    !Number.isSafeInteger(revision) ||
    revision < 1 ||
    typeof key !== "string" ||
    !isId(key) ||
    body?.confirmDelete !== id ||
    body.expectedOpen !== false ||
    Object.keys(body).length !== 5
  )
    return fail("O‘chirish tasdig‘i noto‘g‘ri.", 400);
  const root = rootOf(env);
  const documents = [root + "/groups/" + id, root + "/codes/" + code];
  const receipt = JSON.stringify([teacherId, id, revision, key]);
  const success = () => Response.json({ deleted: id, requestId: key });
  const unavailable = () =>
    fail("Guruh o‘chirilgani tasdiqlanmadi. Ro‘yxatni yangilang.", 503);
  const conflict = () =>
    fail("Guruh holati o‘zgargan. Ro‘yxatni yangilang.", 409);
  for (let attempt = 0; attempt < 2; attempt++) {
    let transaction: string | undefined;
    let committed = false;
    try {
      const rows = await firestore(env, "batchGet", {
        documents,
        newTransaction: { readWrite: {} },
      }).then(firestoreRows<DocumentRow>);
      transaction = rows[0]?.transaction;
      const checked = orderedDocuments(documents, rows);
      if (!transaction || !checked) return unavailable();
      const group = checked[0].found,
        mapping = checked[1].found;
      if (
        !group &&
        mapping?.fields.retired?.booleanValue &&
        mapping.fields.deletion?.stringValue === receipt
      )
        return success();
      if (!group || group.fields.teacherId?.stringValue !== teacherId)
        return fail("Guruh topilmadi.", 404);
      const f = group.fields;
      if (
        !f.archived?.booleanValue ||
        f.joinOpen?.booleanValue !== false ||
        f.code?.stringValue !== code ||
        f.managementRevision?.integerValue !== String(revision) ||
        !group.updateTime ||
        !mapping?.updateTime ||
        mapping.fields.groupId?.stringValue !== id ||
        mapping.fields.retired
      )
        return conflict();
      if (f.scopedActivity?.booleanValue !== true || f.scheduleRevision)
        return fail(
          "Guruhning avvalgi faoliyatini istisno qilib bo‘lmaydi. Uni arxivda saqlang.",
          409,
        );
      const reason = await blocker(env, id, transaction);
      if (reason) return fail(reason + " Guruhni arxivda saqlang.", 409);
      // Retire the invitation atomically. Keep groupCreations so an old request
      // cannot recreate a deleted group after a delayed reply.
      const saved = await firestore(env, "commit", {
        transaction,
        writes: [
          {
            delete: group.name,
            currentDocument: { updateTime: group.updateTime },
          },
          {
            update: {
              name: mapping.name,
              fields: {
                retired: { booleanValue: true },
                deletion: { stringValue: receipt },
              },
            },
            currentDocument: { updateTime: mapping.updateTime },
          },
        ],
      }).catch(() => null);
      if (saved?.ok) {
        committed = true;
        return success();
      }
      if (saved && (await writeConflict(saved))) return conflict();
    } catch {
      return unavailable();
    } finally {
      if (transaction && !committed)
        await firestore(env, "rollback", { transaction }).catch(() => null);
    }
  }
  return unavailable();
}
