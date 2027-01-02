import { printVersion } from "../src/shared/questionCopies.ts";
import type { Env } from "./auth";
import type { ServiceEnv } from "./google";
import { firestore, firestoreRows, queryRows, type ReadScope } from "./groups";
import {
  list,
  type GradeDoc as Doc,
  type GradeFields as Fields,
} from "./grades";

type Database = Env & ServiceEnv;
type Identity = { id: string; print?: string };
const marker = "lookup:" + printVersion + "1";
const text = (stringValue: string) => ({ stringValue });
const from = [{ collectionId: "tests" }];
const filter = (fieldPath: string, op: string, value: Fields[string]) => ({
  fieldFilter: { field: { fieldPath }, op, value },
});
const and = (filters: unknown[]) =>
  filters.length === 1
    ? filters[0]
    : { compositeFilter: { op: "AND", filters } };

function terms(questions: Identity[]) {
  return [
    ...new Set(
      questions.flatMap(({ id, print }) =>
        print ? ["id:" + id, "print:" + print] : ["id:" + id],
      ),
    ),
  ];
}

// Belgini va kalitlarni bitta maydonga yozamiz. Qoralama faqat ID bo‘yicha topiladi.
export function questionLookupKeys(questions: Identity[]) {
  return { arrayValue: { values: [marker, ...terms(questions)].map(text) } };
}

export function hasLookup(fields: Fields) {
  return list(fields.questionLookupKeys).some((v) => v.stringValue === marker);
}

class MissingIndex extends Error {}
async function checkIndex(response: Response) {
  if (response.status === 400) {
    const data = (await response.json()) as
      | { error?: { status?: string; message?: string } }
      | { error?: { status?: string; message?: string } }[];
    const error = (Array.isArray(data) ? data[0] : data)?.error;
    if (
      error?.status === "FAILED_PRECONDITION" &&
      /requires an index/i.test(error.message ?? "")
    )
      throw new MissingIndex();
    throw new Error("Savollar tarixi so‘rovi bajarilmadi.");
  }
  return response;
}

// Bir xil tranzaksiya yoki readTime da belgilangan testlar jami testlarning
// qism to‘plami. Hatto bitta eski hujjat bo‘lsa ham to‘liq tekshiruvga qaytamiz.
async function covered(env: Database, scope: ReadScope, owner: unknown) {
  async function count(filters: unknown[]) {
    const response = await firestore(env, "runAggregationQuery", {
      ...scope,
      structuredAggregationQuery: {
        structuredQuery: { from, where: and(filters) },
        aggregations: [{ alias: "tests", count: {} }],
      },
    });
    const rows = await firestoreRows<{ result?: { aggregateFields?: Fields } }>(
      await checkIndex(response),
    );
    const results = rows.filter((r) => r.result);
    const n = results[0]?.result?.aggregateFields?.tests?.integerValue;
    if (results.length !== 1 || !n || !/^\d+$/.test(n))
      throw new Error("Testlar soni tekshirilmadi.");
    return n;
  }
  const total = await count([owner]);
  return (
    total === "0" ||
    total ===
      (await count([
        owner,
        filter("questionLookupKeys", "ARRAY_CONTAINS", text(marker)),
      ]))
  );
}

type Window = { after?: string; limit: number };
export type Search = {
  questions?: Identity[];
  disclosed?: boolean;
  page?: Window;
  maintenance?: Window;
  summary?: boolean;
};

export async function findTests(
  env: Database,
  teacher: string,
  scope: ReadScope | undefined,
  fields: string[],
  search: Search,
) {
  const owner = filter("teacherId", "EQUAL", text(teacher));
  const root = `projects/${env.VITE_FIREBASE_PROJECT_ID}/databases/(default)/documents/tests/`;
  async function query(keys?: string[], disclosed = false, window?: Window) {
    const where = keys
      ? and([
          owner,
          filter("questionLookupKeys", "ARRAY_CONTAINS_ANY", {
            arrayValue: { values: keys.map(text) },
          }),
        ])
      : owner;
    const order = disclosed
      ? "analysisOpenedAt"
      : window
        ? "__name__"
        : undefined;
    const response = await firestore(env, "runQuery", {
      ...scope,
      structuredQuery: {
        from,
        where,
        select: { fields: fields.map((fieldPath) => ({ fieldPath })) },
        ...(order && {
          orderBy: [{ field: { fieldPath: order }, direction: "ASCENDING" }],
        }),
        ...(window && { limit: window.limit }),
        ...(window?.after && {
          startAt: {
            before: false,
            values: [{ referenceValue: root + window.after }],
          },
        }),
      },
    });
    const rows = await queryRows(await checkIndex(response));
    const docs = rows.flatMap((r) => r.document ?? []);
    if (
      docs.some(
        (doc) =>
          doc.fields.teacherId?.stringValue !== teacher ||
          !doc.name.startsWith(root),
      )
    )
      throw new Error("Test egasi mos emas.");
    return docs;
  }
  const keys = terms(search.questions ?? []);
  let complete: boolean | undefined;
  if (scope && (keys.length || search.summary)) {
    try {
      complete = await covered(env, scope, owner);
      if (complete && keys.length) {
        const matches = new Map<string, Doc>();
        // Bitta test bir nechta ID yoki imzo orqali bir necha paketda topilishi mumkin.
        for (let start = 0; start < keys.length; start += 30) {
          const docs = await query(
            keys.slice(start, start + 30),
            search.disclosed,
            search.page,
          );
          for (const doc of docs) matches.set(doc.name, doc);
        }
        return { docs: [...matches.values()], needsIndex: false };
      }
    } catch (error) {
      if (!(error instanceof MissingIndex)) throw error;
    }
  }
  if (search.disclosed) {
    try {
      return { docs: await query(undefined, true), needsIndex: false };
    } catch (error) {
      if (!(error instanceof MissingIndex)) throw error;
    }
  }
  if (search.summary && complete === undefined)
    fields.push("questionLookupKeys");
  const docs = await query(undefined, false, search.maintenance);
  return {
    docs,
    needsIndex:
      complete === false ||
      (search.summary &&
        complete === undefined &&
        docs.some((d) => !hasLookup(d.fields))),
  };
}
