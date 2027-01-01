import type { Env } from "./auth";
import { isId } from "./draft";
import type { ServiceEnv } from "./google";
import type { GradeDoc } from "./grades";
import { firestore, firestoreRows } from "./groups";

type Filter = {
  fieldFilter: {
    field: { fieldPath: string };
    op: "EQUAL" | "IN";
    value:
      | { stringValue: string }
      | { arrayValue: { values: { stringValue: string }[] } };
  };
};

function equal(fieldPath: string, stringValue: string): Filter {
  return {
    fieldFilter: { field: { fieldPath }, op: "EQUAL", value: { stringValue } },
  };
}

// Eski guruhlarda urinish va ruxsatlarda groupId yo‘q bo‘lishi mumkin.
// Boshqa guruhlarni tranzaksiyaga qo‘shmaslik uchun faqat shu guruhning
// e’lon qilingan testlarini tanlaymiz. Yangi guruhlarga bu o‘qish kerak emas.
export async function groupActivity(
  env: Env & ServiceEnv,
  root: string,
  groupId: string,
  uid: string,
  transaction: string,
  scoped: boolean,
) {
  async function query(
    collectionId: string,
    filters: Filter[],
    fields?: string[],
  ) {
    const response = await firestore(env, "runQuery", {
      transaction,
      structuredQuery: {
        from: [{ collectionId }],
        select: fields && {
          fields: fields.map((fieldPath) => ({ fieldPath })),
        },
        where: { compositeFilter: { op: "AND", filters } },
      },
    });
    const rows = await firestoreRows<{ document?: GradeDoc }>(response);
    return rows.flatMap(({ document }) => (document ? [document] : []));
  }

  const byGroup = equal("groupId", groupId);
  const scopes: Filter[] = [];
  if (scoped) scopes.push(byGroup);
  else {
    const tests = await query(
      "tests",
      [byGroup, equal("status", "published")],
      ["groupId"],
    );
    const ids = tests.map((test) => {
      const id = test.name.split("/").pop()!;
      if (
        !isId(id) ||
        test.name !== root + "/tests/" + id ||
        test.fields.groupId?.stringValue !== groupId
      )
        throw Error();
      return { stringValue: id };
    });
    for (let i = 0; i < ids.length; i += 30)
      scopes.push({
        fieldFilter: {
          field: { fieldPath: "testId" },
          op: "IN",
          value: { arrayValue: { values: ids.slice(i, i + 30) } },
        },
      });
  }

  return async (collection: "permissions" | "attempts", fields?: string[]) => {
    const result: GradeDoc[] = [];
    for (const scope of scopes) {
      const filters = [equal("studentId", uid), scope];
      if (collection === "attempts") filters.push(equal("status", "active"));
      for (const doc of await query(collection, filters, fields)) {
        const id = doc.fields.testId?.stringValue;
        if (
          !id ||
          !isId(id) ||
          doc.fields.studentId?.stringValue !== uid ||
          doc.name !== root + "/" + collection + "/" + id + "_" + uid
        )
          throw Error();
        result.push(doc);
      }
    }
    return result;
  };
}

export type GroupActivity = Awaited<ReturnType<typeof groupActivity>>;
