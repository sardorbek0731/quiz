import type { Env } from "./auth";
import type { ServiceEnv } from "./google";
import type { GradeDoc } from "./grades";
import { firestore, firestoreRows } from "./groups";
import { effectiveTest } from "./releaseRounds";
import { entryWindow } from "./timing";
import { activeAttempts } from "./testState";
import { readUsageDocs } from "./questionUsage";
import { isId } from "./draft";

const equal = (fieldPath: string, stringValue: string) => ({
  fieldFilter: { field: { fieldPath }, op: "EQUAL", value: { stringValue } },
});

// Check the current group inside the management transaction. Closed tests
// keep their publication policy; cancelled and archived tests have no entry.
export async function groupArchiveBlock(
  env: Env & ServiceEnv,
  group: GradeDoc,
  transaction: string,
  now: number,
) {
  const id = group.name.split("/").pop()!;
  const root = group.name.slice(0, -("/groups/" + id).length);
  if (!Number.isFinite(now)) throw Error();
  async function query(
    collectionId: string,
    where: unknown,
    fields: string[],
    parent = "",
  ) {
    const response = await firestore(
      env,
      "runQuery",
      {
        transaction,
        structuredQuery: {
          from: [{ collectionId }],
          where,
          select: { fields: fields.map((fieldPath) => ({ fieldPath })) },
          ...(parent && { limit: 1 }),
        },
      },
      undefined,
      parent,
    );
    const rows = await firestoreRows<{
      document?: GradeDoc;
      readTime?: string;
    }>(response);
    return rows.flatMap((row) => {
      if (row.document) return [row.document];
      if (!row.readTime) throw Error();
      return [];
    });
  }
  const pending = await query(
    "members",
    equal("status", "pending"),
    ["status"],
    "/groups/" + id,
  );
  if (pending.length)
    return "Avval guruhdagi kutilayotgan arizalarni ko‘rib chiqing.";
  const tests = await query(
    "tests",
    {
      compositeFilter: {
        op: "AND",
        filters: [equal("groupId", id), equal("status", "published")],
      },
    },
    [
      "teacherId",
      "groupId",
      "title",
      "opensAt",
      "closesAt",
      "scheduleBoundary",
      "timingMode",
      "status",
    ],
  );
  const titles = new Map<string, string>();
  for (const doc of tests) {
    const f = effectiveTest(doc).fields;
    const testId = doc.name.split("/").pop()!;
    if (
      !isId(testId) ||
      doc.name !== root + "/tests/" + testId ||
      f.groupId?.stringValue !== id ||
      f.teacherId?.stringValue !== group.fields.teacherId.stringValue ||
      f.status?.stringValue !== "published"
    )
      throw Error();
    const title =
      "“" +
      (f.title?.stringValue ?? "Test") +
      "” (ID " +
      testId.slice(0, 8) +
      ")";
    titles.set(testId, title);
    const state = entryWindow(f, now);
    if (state === "invalid") throw Error();
    if (state === "scheduled")
      return title + " rejalangan. Avval testni yakunlang yoki bekor qiling.";
    if (state === "open")
      return title + " ochiq. Avval testga kirishni yoping.";
  }
  const ids = [...titles.keys()];
  for (let i = 0; i < ids.length; i += 30) {
    const batch = ids.slice(i, i + 30);
    const attempts = await activeAttempts(env, batch, { transaction });
    const active = attempts.find((r) => r.document)?.document;
    if (active)
      return (
        (titles.get(active.fields.testId.stringValue!) ?? "Test") +
        " bo‘yicha barcha urinishlar yakunlanib, baholanishini kuting."
      );
    const slots = await query(
      "permissions",
      {
        fieldFilter: {
          field: { fieldPath: "testId" },
          op: "IN",
          value: {
            arrayValue: {
              values: batch.map((stringValue) => ({ stringValue })),
            },
          },
        },
      },
      ["testId", "studentId", "status", "permissionId", "expiresAt"],
    );
    const legacy = new Map<string, string>();
    for (const slot of slots) {
      const f = slot.fields;
      const test = f.testId?.stringValue,
        uid = f.studentId?.stringValue;
      if (
        !test ||
        !batch.includes(test) ||
        !uid ||
        slot.name !== root + "/permissions/" + test + "_" + uid
      )
        throw Error();
      const status = f.status?.stringValue;
      if (status === "used" || status === "revoked" || status === "expired")
        continue;
      const expires = Date.parse(f.expiresAt?.timestampValue ?? "");
      if (
        !Number.isFinite(expires) ||
        (status !== "available" && (f.permissionId || f.status))
      )
        throw Error();
      if (expires <= now) continue;
      const message =
        titles.get(test) +
        " uchun amaldagi ruxsat bor. Uni bekor qiling yoki muddati tugashini kuting.";
      if (status === "available") return message;
      // Legacy grants without status were consumed by the first attempt.
      legacy.set("attempts/" + test + "_" + uid, message);
    }
    const used = await readUsageDocs(env, [...legacy.keys()], ["status"], {
      transaction,
    });
    for (const [path, message] of legacy)
      if (used.get(path)?.status?.stringValue !== "submitted") return message;
  }
}
