import { belongsTo } from "./attemptId";
import { effectiveTest } from "./releaseRounds";
import type { Env } from "./auth";
import type { ServiceEnv } from "./google";
import type { GradeDoc as Doc, GradeFields as Fields } from "./grades";
import { firestore, firestoreRows } from "./groups";

type Database = Env & ServiceEnv;

// Eski testlarda vaqt faqat jurnalda saqlangan. Testning updateTime
// qiymati savollar indeksi yangilanganda ham o‘zgarishi mumkin.
export async function restoreCancellationTime(
  env: Database,
  testId: string,
  test: Fields,
  readTime?: string,
) {
  if (test.status?.stringValue !== "cancelled" || test.cancelledAt || !readTime)
    return;
  const filters = Object.entries({
    testId,
    teacherId: test.teacherId.stringValue,
    action: "test:cancel",
  }).map(([fieldPath, stringValue]) => ({
    fieldFilter: { field: { fieldPath }, op: "EQUAL", value: { stringValue } },
  }));
  const response = await firestore(env, "runQuery", {
    readTime,
    structuredQuery: {
      from: [{ collectionId: "auditLog" }],
      where: { compositeFilter: { op: "AND", filters } },
      select: { fields: [{ fieldPath: "at" }] },
      limit: 2,
    },
  });
  const rows = await firestoreRows<{ document?: Doc }>(response);
  const entries = rows.flatMap((row) => row.document ?? []);
  const at = entries[0]?.fields.at;
  if (
    entries.length === 1 &&
    Date.parse(at?.timestampValue ?? "") <= Date.parse(readTime)
  )
    test.cancelledAt = at;
}

// Bir sahifadagi barcha hujjatlar test bilan bir vaqtdagi holatdan o‘qiladi.
export function historyReader(
  env: Database,
  scope: { testId: string } & ({ studentId: string } | { teacherId: string }),
) {
  const root = `projects/${env.VITE_FIREBASE_PROJECT_ID}/databases/(default)/documents`;
  const path = (name: string) => root + "/" + name;
  let readTime: string | undefined;

  async function read(paths: string[], fieldPaths?: string[]) {
    const pending = new Set(paths.map(path));
    const response = await firestore(env, "batchGet", {
      documents: [...pending],
      readTime,
      ...(fieldPaths && { mask: { fieldPaths } }),
    });
    const rows = await firestoreRows<{
      found?: Doc;
      missing?: string;
      readTime?: string;
    }>(response);
    readTime ??= rows[0]?.readTime;
    // Faqat aniq "missing" javobi hujjat yo‘qligini bildiradi.
    const docs = new Map<string, Doc>();
    for (const { found, missing } of rows) {
      const name = found?.name ?? missing;
      if (!name || !pending.delete(name))
        throw new Error("Tarix hujjati mos emas.");
      if (found) docs.set(name, found);
    }
    if (pending.size) throw new Error("Tarix to‘liq o‘qilmadi.");
    return (name: string) => docs.get(path(name));
  }

  async function readOne(path: string, fieldPaths?: string[]) {
    const get = await read([path], fieldPaths);
    return get(path);
  }

  async function query(
    collectionId: "attemptHistory" | "auditLog" | "gradeChanges",
    conditions: Record<string, string | string[]>,
    fields: string[],
    limit?: number,
  ): Promise<Doc[]> {
    const filters = Object.entries({ ...conditions, ...scope }).map(
      ([fieldPath, stringValue]) => ({
        fieldFilter: {
          field: { fieldPath },
          op: Array.isArray(stringValue) ? "IN" : "EQUAL",
          value: Array.isArray(stringValue)
            ? {
                arrayValue: {
                  values: stringValue.map((s) => ({ stringValue: s })),
                },
              }
            : { stringValue },
        },
      }),
    );
    const response = await firestore(env, "runQuery", {
      readTime,
      structuredQuery: {
        from: [{ collectionId }],
        where: { compositeFilter: { op: "AND", filters } },
        select: { fields: fields.map((fieldPath) => ({ fieldPath })) },
        limit,
      },
    });
    const [field, values] =
      Object.entries(conditions).find(([, value]) => Array.isArray(value)) ??
      [];
    if (response.status === 400 && field && Array.isArray(values)) {
      const { error } = (await response.json()) as {
        error?: { status?: string; message?: string };
      };
      if (
        error?.status === "FAILED_PRECONDITION" &&
        /requires an index/i.test(error.message ?? "")
      ) {
        const batches = await Promise.all(
          values.map((value) =>
            query(collectionId, { ...conditions, [field]: value }, fields),
          ),
        );
        return batches.flat();
      }
    }
    const rows = await firestoreRows<{ document?: Doc }>(response);
    return rows.flatMap(({ document }) => (document ? [document] : []));
  }

  return {
    root,
    read,
    readOne,
    query,
    get readTime() {
      return readTime;
    },
  };
}

export async function historyStore(
  env: Database,
  testId: string,
  studentId: string,
) {
  const reader = historyReader(env, { testId, studentId });
  const testDoc = effectiveTest(await reader.readOne("tests/" + testId));
  const belongs = (f: Fields) =>
    belongsTo(f, testId, studentId, testDoc?.fields.teacherId?.stringValue);
  return {
    ...reader,
    testId,
    studentId,
    testDoc,
    currentPath: `attempts/${testId}_${studentId}`,
    belongs,
  };
}

export type HistoryStore = Awaited<ReturnType<typeof historyStore>>;
