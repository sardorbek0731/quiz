import { effectiveTest } from "./releaseRounds";
import type { Env } from "./auth";
import type { ServiceEnv } from "./google";
import type { GradeDoc as Doc, GradeFields as Fields } from "./grades";
import { firestore } from "./groups";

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
    const response = await firestore(env, "batchGet", {
      documents: paths.map(path),
      readTime,
      ...(fieldPaths && { mask: { fieldPaths } }),
    });
    if (!response.ok) throw new Error("Tarix o‘qilmadi");
    const rows = (await response.json()) as {
      found?: Doc;
      readTime?: string;
    }[];
    readTime ??= rows[0]?.readTime;
    const docs = new Map(
      rows.flatMap(({ found }) =>
        found ? [[found.name, found] as const] : [],
      ),
    );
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
    f.testId?.stringValue === testId &&
    f.studentId?.stringValue === studentId &&
    (!f.teacherId ||
      f.teacherId.stringValue === testDoc?.fields.teacherId?.stringValue);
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
