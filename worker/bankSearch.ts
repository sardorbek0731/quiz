import {
  bankWords as words,
  normalizeTopic as normalize,
  bankFilter,
} from "../src/shared/bankFilter.ts";
import { bankKeys } from "./bankCopies";
import { isId } from "./draft";
import { list } from "./grades";
import {
  firestore,
  firestoreRows,
  orderedDocuments,
  queryRows,
  rootOf,
  type DocumentRow,
} from "./groups";
import type { Env } from "./auth";
import type { ServiceEnv } from "./google";
import { pageKey, readPage, signPage } from "./pageToken";

type Database = Env & ServiceEnv;
type Scope = { readTime: string };
type Cursor = Scope & { after: string; indexed: boolean };
const text = (stringValue: string) => ({ stringValue });
const from = [{ collectionId: "questions" }];
const prefix = (s: string) => Array.from(s).slice(0, 6).join("");
const token = (owner: string, value: string) =>
  JSON.stringify([1, owner, value]);
const ownerFilter = (owner: string) => ({
  fieldFilter: {
    field: { fieldPath: "teacherId" },
    op: "EQUAL",
    value: text(owner),
  },
});
const termFilter = (owner: string, value: string) => ({
  fieldFilter: {
    field: { fieldPath: "bankSearch" },
    op: "ARRAY_CONTAINS",
    value: text(token(owner, value)),
  },
});

// Bitta egaga tegishli kalit bilan bitta array indeksidan foydalanamiz.
// Uzoq so‘zlar va qo‘shimcha filtrlar serverda qayta tekshiriladi.
export function searchFields(
  owner: string,
  topic: string,
  title: string,
  type: string,
) {
  const values = new Set([
    "ready",
    "topic:" + normalize(topic),
    "type:" + type,
  ]);
  for (const word of words(topic + " " + title)) {
    let part = "";
    for (const ch of prefix(word)) {
      part += ch;
      values.add("word:" + part);
    }
  }
  return {
    bankSearch: {
      arrayValue: { values: [...values].map((v) => text(token(owner, v))) },
    },
  };
}

export async function coverage(
  env: Database,
  owner: string,
  scope: Scope | { transaction: string },
) {
  async function count(where: ReturnType<typeof ownerFilter>) {
    const rows = await firestoreRows<{
      result?: { aggregateFields?: { n?: { integerValue?: string } } };
    }>(
      await firestore(env, "runAggregationQuery", {
        ...scope,
        structuredAggregationQuery: {
          structuredQuery: { from, where },
          aggregations: [{ alias: "n", count: {} }],
        },
      }),
    );
    const results = rows.filter((r) => r.result);
    const n = results[0]?.result?.aggregateFields?.n?.integerValue;
    if (results.length !== 1 || !n || !/^\d+$/.test(n)) throw Error();
    return n;
  }
  const [all, ready] = await Promise.all([
    count(ownerFilter(owner)),
    count(termFilter(owner, "ready")),
  ]);
  return all === ready;
}

async function scan(
  env: Database,
  owner: string,
  scope: Scope | undefined,
  after: string,
  limit: number,
  term?: string,
) {
  const root = rootOf(env) + "/questions/";
  const rows = await queryRows(
    await firestore(env, "runQuery", {
      ...scope,
      structuredQuery: {
        ...(scope && {
          select: {
            fields: [
              "teacherId",
              "topic",
              "type",
              "text",
              "options",
              "bankRevision",
            ].map((fieldPath) => ({ fieldPath })),
          },
        }),
        from,
        where: term ? termFilter(owner, term) : ownerFilter(owner),
        orderBy: [{ field: { fieldPath: "__name__" }, direction: "ASCENDING" }],
        ...(after && {
          startAt: {
            before: false,
            values: [{ referenceValue: root + after }],
          },
        }),
        limit,
      },
    }),
  );
  let last = after;
  return rows.flatMap(({ document: d }) => {
    if (!d) return [];
    const id = d.name.slice(root.length);
    if (
      !d.name.startsWith(root) ||
      !isId(id) ||
      id <= last ||
      !d.updateTime ||
      d.fields.teacherId?.stringValue !== owner
    )
      throw Error();
    last = id;
    return [{ id, fields: d.fields, updateTime: d.updateTime }];
  });
}

export async function prepareSearch(
  request: Request,
  env: Database,
  owner: string,
) {
  const after = new URL(request.url).searchParams.get("after") ?? "";
  if (after && !isId(after))
    return Response.json({ error: "Sahifa noto‘g‘ri." }, { status: 400 });
  try {
    const docs = await scan(env, owner, undefined, after, 51);
    const writes = [];
    for (const d of docs.slice(0, 50)) {
      const f = d.fields;
      if (
        list(f.bankSearch).some(
          (v) => v.stringValue === token(owner, "ready"),
        ) &&
        f.copyExact &&
        f.copyStem
      )
        continue;
      const title = f.text?.stringValue ?? "",
        topic = f.topic?.stringValue ?? "";
      const options = list(f.options).map(
        (v) => v.mapValue?.fields?.text?.stringValue ?? "",
      );
      // Texnik yangilanishda eski qoralama versiyasini saqlaymiz.
      // Mazmun tahriri hujjatni to‘liq almashtiradi va bu maydonni olib tashlaydi.
      const fields = {
        ...searchFields(owner, topic, title, f.type?.stringValue ?? ""),
        ...(await bankKeys(owner, title, options)),
        bankRevision: f.bankRevision ?? text(d.updateTime),
      };
      writes.push({
        update: { name: rootOf(env) + "/questions/" + d.id, fields },
        updateMask: { fieldPaths: Object.keys(fields) },
        currentDocument: { updateTime: d.updateTime },
      });
    }
    if (writes.length && !(await firestore(env, "commit", { writes })).ok)
      throw Error();
    return Response.json({
      prepared: writes.length,
      next: docs.length > 50 ? docs[49].id : null,
    });
  } catch {
    return Response.json(
      { error: "Indeks tayyorlanmadi. Bankni yangilab qayta urining." },
      { status: 503 },
    );
  }
}

export async function searchPage(
  request: Request,
  env: Database,
  owner: string,
  now: Scope,
) {
  const p = new URL(request.url).searchParams;
  const query = p.get("q") ?? "",
    topic = normalize(p.get("topic") ?? ""),
    type = p.get("type") ?? "";
  const pinned = [
    ...new Set(request.headers.get("X-Bank-Selected")?.split(",") ?? []),
  ];
  if (
    query.length > 120 ||
    topic.length > 120 ||
    !["", "single", "multiple"].includes(type) ||
    pinned.length > 100 ||
    !pinned.every(isId)
  )
    return Response.json(
      { error: "Qidiruv yoki tanlov noto‘g‘ri." },
      { status: 400 },
    );
  const { parts, matches } = bankFilter(query, topic, type);
  const key = await pageKey(env, "bank-search", [owner, topic, type, ...parts]);
  const header = request.headers.get("X-Bank-Page");
  const cursor = header
    ? await readPage<Cursor>(key, Date.parse(now.readTime), header)
    : undefined;
  if (header && !cursor)
    return Response.json(
      { error: "Bank sahifasi eskirgan. Bankni yangilang." },
      { status: 412 },
    );
  const scope = { readTime: cursor?.readTime ?? now.readTime };
  const indexed = cursor?.indexed ?? (await coverage(env, owner, scope));
  const term = indexed
    ? parts.length
      ? "word:" + prefix(parts[0])
      : topic
        ? "topic:" + topic
        : type
          ? "type:" + type
          : undefined
    : undefined;
  // 15 ta savolning ID, imzo va zaxira kalitlari 30 tadan ikki so‘rovga sig‘adi.
  const size = 15;
  const budget = 60;
  let after = cursor?.after ?? "";
  const start = after;
  const questions: Awaited<ReturnType<typeof scan>> = [];
  let more = false;
  for (let seen = 0; seen < budget; ) {
    const limit = Math.min(size + 1, budget - seen + 1);
    const docs = await scan(env, owner, scope, after, limit, term);
    more = docs.length === limit;
    for (const row of docs.slice(0, limit - 1)) {
      seen++;
      after = row.id;
      const f = row.fields;
      if (
        !matches({
          topic: f.topic?.stringValue ?? "",
          type: f.type?.stringValue ?? "",
          text: f.text?.stringValue ?? "",
        })
      )
        continue;
      questions.push(row);
      if (questions.length === size) {
        more = row !== docs.at(-1);
        break;
      }
    }
    if (!more || questions.length === size) break;
  }
  const ids = questions.map((q) => q.id);
  const extra = pinned.filter((id) => !ids.includes(id));
  const root = rootOf(env);
  const paths = [
    ...extra.map((id) => root + "/questions/" + id),
    ...[...ids, ...extra].map((id) => root + "/answerKeys/" + id),
  ];
  const keys = [];
  for (let i = 0; i < paths.length; i += 100) {
    const documents = paths.slice(i, i + 100);
    const rows = orderedDocuments(
      documents,
      await firestoreRows<DocumentRow>(
        await firestore(env, "batchGet", {
          ...scope,
          documents,
          mask: {
            fieldPaths: [
              "teacherId",
              "topic",
              "type",
              "text",
              "options",
              "bankRevision",
              "correct",
            ],
          },
        }),
      ),
    );
    if (!rows) throw Error();
    for (const { found: d } of rows) {
      if (!d || d.fields.teacherId?.stringValue !== owner) continue;
      if (!d.updateTime) throw Error();
      const row = {
        id: d.name.split("/").pop()!,
        fields: d.fields,
        updateTime: d.updateTime,
      };
      if (d.name.startsWith(root + "/questions/")) questions.push(row);
      else keys.push(row);
    }
  }
  const sign = (after: string) => {
    const data: Cursor = { ...scope, after, indexed };
    return signPage(key, data);
  };
  return {
    scope,
    questions,
    keys,
    ids,
    meta: {
      needsSearchIndex: !indexed,
      current: await sign(start),
      next: more ? await sign(after) : null,
    },
  };
}
