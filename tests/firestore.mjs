import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const worker = new URL("../worker/", import.meta.url).href;

// Use Node's TypeScript support for the Worker's extensionless imports.
// No credentials or external network are needed for these tests.
registerHooks({
  resolve(id, context, next) {
    if (context.parentURL?.startsWith(worker) && /^\.\/\w+$/.test(id)) {
      return next(id + ".ts", context);
    }
    return next(id, context);
  },
  load(url, context, next) {
    if (url === worker + "google.ts") {
      return {
        format: "module",
        source: 'export async function getAccessToken() { return "local"; }',
        shortCircuit: true,
      };
    }
    return next(url, context);
  },
});

export const env = { VITE_FIREBASE_PROJECT_ID: "demo-quiz" };
const root = "projects/demo-quiz/databases/(default)/documents/";

// Only the operations exercised by the teacher and student scenarios.
export function mockFirestore(t) {
  const docs = new Map();
  const transactions = new Map();
  let revision = 0;
  function put(path, fields) {
    docs.set(path, {
      name: root + path,
      updateTime: String(++revision),
      fields: structuredClone(fields),
    });
  }
  const get = (path) => docs.get(path);
  const pathOf = (name) => {
    assert.ok(name.startsWith(root));
    return name.slice(root.length);
  };

  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(new URL(url).host, "firestore.googleapis.com");
    if (new URL(url).pathname.endsWith("/members")) {
      const params = new URL(url).searchParams;
      const start = Number(params.get("pageToken") ?? 0);
      const end = start + Number(params.get("pageSize"));
      assert.ok(end > start);
      const prefix = pathOf(new URL(url).pathname.slice("/v1/".length)) + "/";
      const members = [...docs]
        .filter(([path]) => path.startsWith(prefix))
        .map(([, doc]) => doc);
      return Response.json({
        documents: members.slice(start, end),
        nextPageToken: end < members.length ? String(end) : undefined,
      });
    }
    const body = JSON.parse(init.body);
    if (url.endsWith(":rollback")) {
      transactions.delete(body.transaction);
      return Response.json({});
    }
    if (url.endsWith(":batchGet")) {
      assert.ok(body.documents.length > 0);
      const rows = body.documents
        .map((name) => {
          const found = get(pathOf(name));
          return found ? { found } : { missing: name };
        })
        .reverse();
      if (body.newTransaction) {
        assert.deepEqual(body.newTransaction, { readWrite: {} });
        const transaction = crypto.randomUUID();
        transactions.set(transaction, rows);
        rows.unshift({ transaction });
      } else if (body.transaction) {
        const reads = transactions.get(body.transaction);
        assert.ok(reads);
        reads.push(...rows);
      }
      return Response.json(rows);
    }
    if (url.endsWith(":runQuery")) {
      const query = body.structuredQuery;
      const filters = query.where.compositeFilter?.filters ?? [query.where];
      if (query.where.compositeFilter)
        assert.equal(query.where.compositeFilter.op, "AND");
      const rows = [];
      for (const [path, document] of docs) {
        if (
          path.split("/")[0] === query.from[0].collectionId &&
          filters.every(
            ({ fieldFilter: f }) =>
              f.op === "EQUAL" &&
              document.fields[f.field.fieldPath]?.stringValue ===
                f.value.stringValue,
          )
        ) {
          const selection = query.select?.fields;
          const fields = selection
            ? Object.fromEntries(
                selection.flatMap(({ fieldPath }) =>
                  document.fields[fieldPath]
                    ? [[fieldPath, document.fields[fieldPath]]]
                    : [],
                ),
              )
            : document.fields;
          rows.push({ document: { ...document, fields } });
          if (rows.length === query.limit) break;
        }
      }
      if (body.newTransaction) {
        assert.deepEqual(body.newTransaction, { readWrite: {} });
        const transaction = crypto.randomUUID();
        transactions.set(
          transaction,
          rows.map(({ document }) => ({ found: document })),
        );
        rows.unshift({ transaction });
      } else if (body.transaction) {
        const reads = transactions.get(body.transaction);
        assert.ok(reads);
        reads.push(...rows.map(({ document }) => ({ found: document })));
      }
      return Response.json(rows);
    }
    assert.ok(url.endsWith(":commit"));
    if (body.transaction) {
      const rows = transactions.get(body.transaction);
      assert.ok(rows);
      transactions.delete(body.transaction);
      for (const { found, missing } of rows) {
        if (missing && get(pathOf(missing)))
          return Response.json({}, { status: 409 });
        if (found && get(pathOf(found.name))?.updateTime !== found.updateTime) {
          return Response.json({}, { status: 409 });
        }
      }
    }
    for (const w of body.writes) {
      const old = get(pathOf(w.update?.name ?? w.delete));
      const check = w.currentDocument;
      if (
        (check?.exists !== undefined && Boolean(old) !== check.exists) ||
        (check?.updateTime && check.updateTime !== old?.updateTime)
      ) {
        return Response.json({}, { status: 409 });
      }
    }
    for (const w of body.writes) {
      if (w.delete) {
        docs.delete(pathOf(w.delete));
        continue;
      }
      const path = pathOf(w.update.name);
      const fields = w.update.fields;
      if (w.updateMask && fields.answers) {
        const changes = fields.answers.mapValue.fields;
        const [id] = Object.keys(changes);
        assert.deepEqual(w.updateMask.fieldPaths, ["answers.`" + id + "`"]);
        const old = get(path).fields;
        const answers = { ...old.answers.mapValue.fields, ...changes };
        put(path, { ...old, answers: { mapValue: { fields: answers } } });
      } else if (w.updateMask) {
        assert.deepEqual(
          Object.keys(fields).sort(),
          w.updateMask.fieldPaths.sort(),
        );
        put(path, { ...get(path).fields, ...fields });
      } else {
        put(path, fields);
      }
    }
    return Response.json({});
  });
  return { put, get };
}
