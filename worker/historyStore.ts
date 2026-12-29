import { belongsTo } from "./attemptId";
import { effectiveTest } from "./releaseRounds";
import type { Env } from "./auth";
import type { ServiceEnv } from "./google";
import type { GradeDoc as Doc, GradeFields as Fields } from "./grades";
import { firestore, firestoreRows } from "./groups";

type Database = Env & ServiceEnv;

// Bir sahifadagi test, urinish, ruxsat va kalit bitta vaqtdagi holatdan o‘qiladi.
export async function historyStore(
  env: Database,
  testId: string,
  studentId: string,
) {
  const root = `projects/${env.VITE_FIREBASE_PROJECT_ID}/databases/(default)/documents`;
  const path = (name: string) => root + "/" + name;
  const currentPath = `attempts/${testId}_${studentId}`;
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
    conditions: Record<string, string>,
    fields: string[],
    limit?: number,
  ) {
    const filters = Object.entries({ testId, studentId, ...conditions }).map(
      ([fieldPath, stringValue]) => ({
        fieldFilter: {
          field: { fieldPath },
          op: "EQUAL",
          value: { stringValue },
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
    if (!response.ok) throw new Error("Tarix o‘qilmadi");
    const rows = (await response.json()) as { document?: Doc }[];
    return rows.flatMap(({ document }) => (document ? [document] : []));
  }

  const testPath = "tests/" + testId;
  const testDoc = effectiveTest(await readOne(testPath));
  const belongs = (f: Fields) =>
    belongsTo(f, testId, studentId, testDoc?.fields.teacherId?.stringValue);
  return {
    root,
    testId,
    studentId,
    testDoc,
    currentPath,
    belongs,
    readTime,
    read,
    readOne,
    query,
  };
}

export type HistoryStore = Awaited<ReturnType<typeof historyStore>>;
