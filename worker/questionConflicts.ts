import type { Env } from "./auth";
import type { ServiceEnv } from "./google";
import type { GradeDoc as Doc } from "./grades";
import { firestore } from "./groups";
import {
  overlaps,
  readUsageDocs,
  usageTests,
  testKindOf,
  questionsOf,
  savedQuestions,
} from "./questionUsage";

type Database = Env & ServiceEnv;

// Yopilish vaqti o‘tgan testda shaxsiy vaqt yoki ruxsat saqlanib qolishi mumkin.
async function outstanding(
  env: Database,
  ids: string[],
  now: number,
  transaction?: string,
) {
  const waiting = new Map<string, "attempts" | "permissions">();
  async function query(
    collectionId: "attempts" | "permissions",
    batch: string[],
  ) {
    const byTest = {
      fieldFilter: {
        field: { fieldPath: "testId" },
        op: "IN",
        value: {
          arrayValue: { values: batch.map((stringValue) => ({ stringValue })) },
        },
      },
    };
    const active = {
      fieldFilter: {
        field: { fieldPath: "status" },
        op: "EQUAL",
        value: { stringValue: "active" },
      },
    };
    const fields =
      collectionId === "attempts"
        ? ["testId"]
        : ["testId", "studentId", "status", "expiresAt", "permissionId"];
    const response = await firestore(env, "runQuery", {
      transaction,
      structuredQuery: {
        from: [{ collectionId }],
        select: { fields: fields.map((fieldPath) => ({ fieldPath })) },
        where:
          collectionId === "attempts"
            ? { compositeFilter: { op: "AND", filters: [byTest, active] } }
            : byTest,
      },
    });
    if (!response.ok)
      throw new Error("Boshqa testdagi urinish va ruxsatlar tekshirilmadi.");
    const rows = (await response.json()) as { document?: Doc }[];
    return rows.flatMap((r) => (r.document ? [r.document.fields] : []));
  }
  if (transaction && ids.length)
    await readUsageDocs(
      env,
      ids.flatMap((id) => ["attemptChanges/" + id, "permissionChanges/" + id]),
      ["revision"],
      transaction,
    );
  for (let i = 0; i < ids.length; i += 30) {
    const batch = ids.slice(i, i + 30);
    const active = await query("attempts", batch);
    for (const f of active) waiting.set(f.testId.stringValue!, "attempts");
    const slots = await query("permissions", batch);
    const legacy = new Map<string, string>();
    for (const f of slots) {
      const id = f.testId.stringValue!;
      if (
        waiting.has(id) ||
        !(Date.parse(f.expiresAt?.timestampValue ?? "") > now)
      )
        continue;
      if (f.status?.stringValue === "available") waiting.set(id, "permissions");
      else if (!f.status && !f.permissionId && f.studentId?.stringValue)
        legacy.set("attempts/" + id + "_" + f.studentId.stringValue, id);
    }
    const used = await readUsageDocs(
      env,
      [...legacy.keys()],
      ["status"],
      transaction,
    );
    for (const [path, id] of legacy)
      if (!used.has(path)) waiting.set(id, "permissions");
  }
  return waiting;
}

export async function questionConflicts(
  env: Database,
  test: Doc,
  transaction?: string,
) {
  const tests = await usageTests(
    env,
    test.fields.teacherId.stringValue!,
    (doc) =>
      doc.name !== test.name &&
      doc.fields.status?.stringValue === "published" &&
      testKindOf(doc.fields) === "control" &&
      !doc.fields.analysisOpenedAt,
    transaction,
  );
  if (!tests.length) return [];
  const path = "testContent/" + test.name.split("/").pop();
  const content = await readUsageDocs(env, [path], ["questions"], transaction);
  const questions = await savedQuestions(
    questionsOf(test.fields),
    content.get(path),
  );
  const matches = overlaps(tests, questions);
  const now = Date.now();
  const closed = matches.filter((m) => Date.parse(m.closesAt ?? "") <= now);
  const waiting = await outstanding(
    env,
    closed.map((t) => t.testId),
    now,
    transaction,
  );
  return matches.flatMap((t) => {
    const state =
      Date.parse(t.opensAt ?? "") > now
        ? "future"
        : !(Date.parse(t.closesAt ?? "") <= now)
          ? "open"
          : waiting.get(t.testId);
    if (!state) return [];
    return [
      {
        testId: t.testId,
        group: t.group,
        title: t.title,
        state,
        questions: t.numbers.map((number) => ({
          number,
          text: questions[number - 1].text,
        })),
      },
    ];
  });
}
