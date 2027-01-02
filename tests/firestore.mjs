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

export function bearer(uid, auth_time = 100) {
  return (
    "Bearer test." +
    Buffer.from(JSON.stringify({ sub: uid, auth_time, iat: 200 })).toString(
      "base64url",
    ) +
    ".mock"
  );
}

export const env = {
  VITE_FIREBASE_PROJECT_ID: "demo-quiz",
  FIREBASE_PRIVATE_KEY: "local-test-only",
};
const root = "projects/demo-quiz/databases/(default)/documents/";

// Only the operations exercised by the teacher and student scenarios.
export function mockFirestore(t) {
  const docs = new Map();
  const snapshots = new Map();
  const snapshot = (time) => snapshots.set(time, structuredClone(docs));
  const transactions = new Map();
  let revision = 0;
  function put(path, fields) {
    docs.set(path, {
      name: root + path,
      updateTime: new Date(Date.now())
        .toISOString()
        .replace("Z", String(++revision).padStart(6, "0") + "Z"),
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
    if (/\/(members|events)$/.test(new URL(url).pathname)) {
      const params = new URL(url).searchParams;
      const start = Number(params.get("pageToken") ?? 0);
      const end = start + Number(params.get("pageSize"));
      assert.ok(end > start);
      const prefix = pathOf(new URL(url).pathname.slice("/v1/".length)) + "/";
      const members = [...(snapshots.get(params.get("readTime")) ?? docs)]
        .filter(([path]) => path.startsWith(prefix))
        .map(([, doc]) => doc);
      if (params.get("orderBy") === "status desc, __name__ desc") {
        const status = (doc) => doc.fields.status.stringValue;
        members.sort((a, b) => {
          const left = status(a) + "/" + a.name,
            right = status(b) + "/" + b.name;
          return left > right ? -1 : left < right ? 1 : 0;
        });
      } else if (params.has("orderBy")) {
        members.sort(
          (a, b) =>
            b.fields.at.timestampValue.localeCompare(
              a.fields.at.timestampValue,
            ) || b.name.localeCompare(a.name),
        );
      }
      return Response.json({
        documents: members.slice(start, end),
        nextPageToken: end < members.length ? String(end) : undefined,
      });
    }
    const body = JSON.parse(init.body);
    const source = snapshots.get(body.readTime) ?? docs;
    if (url.endsWith(":rollback")) {
      transactions.delete(body.transaction);
      return Response.json({});
    }
    if (url.endsWith(":batchGet")) {
      assert.ok(body.documents.length > 0);
      const rows = body.documents
        .map((name) => {
          const found = source.get(pathOf(name));
          if (found && body.mask) {
            const fields = Object.fromEntries(
              body.mask.fieldPaths
                .filter((key) => key in found.fields)
                .map((key) => [key, found.fields[key]]),
            );
            return { found: { ...found, fields } };
          }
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
      return Response.json(
        rows.map((row) => ({
          ...row,
          readTime: body.readTime ?? new Date(Date.now()).toISOString(),
        })),
      );
    }
    const aggregate = url.endsWith(":runAggregationQuery");
    if (url.endsWith(":runQuery") || aggregate) {
      const query = aggregate
        ? body.structuredAggregationQuery.structuredQuery
        : body.structuredQuery;
      const filters =
        query.where?.compositeFilter?.filters ??
        (query.where ? [query.where] : []);
      if (query.where?.compositeFilter)
        assert.equal(query.where.compositeFilter.op, "AND");
      const rows = [];
      const nested = new URL(url).pathname.match(
        /\/documents\/(groups\/[^/]+):runQuery$/,
      );
      const collection =
        (nested ? nested[1] + "/" : "") + query.from[0].collectionId;
      const matches = (doc, filter) => {
        const [top, ...path] = filter.field.fieldPath.split(".");
        const value = path.reduce(
          (v, key) => v?.mapValue?.fields?.[key],
          doc.fields[top],
        );
        if (
          filter.op === "ARRAY_CONTAINS" ||
          filter.op === "ARRAY_CONTAINS_ANY"
        ) {
          const options =
            filter.op === "ARRAY_CONTAINS"
              ? [filter.value]
              : filter.value.arrayValue.values;
          assert.ok(options.length > 0 && options.length <= 30);
          return (
            value?.arrayValue?.values?.some((v) =>
              options.some((o) => o.stringValue === v.stringValue),
            ) ?? false
          );
        }
        if (filter.op === "IN") {
          const options = filter.value.arrayValue.values;
          assert.ok(options.length > 0 && options.length <= 30);
          return options.some((v) =>
            "integerValue" in v
              ? v.integerValue === value?.integerValue
              : v.stringValue === value?.stringValue,
          );
        }
        if (filter.op === "LESS_THAN_OR_EQUAL")
          return (
            Date.parse(value?.timestampValue) <=
            Date.parse(filter.value.timestampValue)
          );
        assert.equal(filter.op, "EQUAL");
        if ("booleanValue" in filter.value)
          return value?.booleanValue === filter.value.booleanValue;
        if ("integerValue" in filter.value)
          return value?.integerValue === filter.value.integerValue;
        return value?.stringValue === filter.value.stringValue;
      };
      for (const [path, document] of source) {
        if (
          path.slice(0, path.lastIndexOf("/")) === collection &&
          (query.orderBy ?? []).every(
            ({ field: { fieldPath } }) =>
              fieldPath === "__name__" || fieldPath in document.fields,
          ) &&
          filters.every(({ fieldFilter }) => matches(document, fieldFilter))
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
          rows.push({
            document: { ...document, fields },
            readTime: body.readTime ?? new Date(Date.now()).toISOString(),
          });
        }
      }
      if (query.orderBy?.[0].field.fieldPath === "grantedAt") {
        assert.deepEqual(query.orderBy, [
          { field: { fieldPath: "grantedAt" }, direction: "DESCENDING" },
          { field: { fieldPath: "__name__" }, direction: "DESCENDING" },
        ]);
        const time = (doc) => doc.fields.grantedAt?.timestampValue;
        const compare = (doc, timestamp, name) =>
          time(doc) !== timestamp
            ? Date.parse(timestamp) - Date.parse(time(doc))
            : doc.name === name
              ? 0
              : doc.name > name
                ? -1
                : 1;
        for (let i = rows.length - 1; i >= 0; i--)
          if (!time(rows[i].document)) rows.splice(i, 1);
        rows.sort((a, b) =>
          compare(a.document, time(b.document), b.document.name),
        );
        if (query.startAt) {
          assert.equal(query.startAt.before, false);
          const [date, name] = query.startAt.values;
          while (
            rows.length &&
            compare(
              rows[0].document,
              date.timestampValue,
              name.referenceValue,
            ) <= 0
          )
            rows.shift();
        }
      } else if (query.orderBy) {
        const [
          {
            field: { fieldPath },
            direction,
          },
        ] = query.orderBy;
        assert.equal(direction, "ASCENDING");
        const key = (doc) =>
          fieldPath === "__name__"
            ? doc.name
            : source.get(pathOf(doc.name)).fields[fieldPath].timestampValue;
        rows.sort((a, b) =>
          key(a.document) < key(b.document)
            ? -1
            : key(a.document) > key(b.document)
              ? 1
              : 0,
        );
        if (query.startAt) {
          assert.equal(fieldPath, "__name__");
          assert.equal(query.startAt.before, false);
          while (
            rows.length &&
            rows[0].document.name <= query.startAt.values[0].referenceValue
          )
            rows.shift();
        }
      }
      if (query.limit) rows.splice(query.limit);
      if (aggregate) {
        assert.ok(body.transaction || body.readTime);
        assert.ok(!(body.transaction && body.readTime));
        const aggs = body.structuredAggregationQuery.aggregations;
        assert.equal(aggs.length, 1);
        assert.deepEqual(aggs[0].count, {});
        const disjunctions =
          filters.find((f) => f.fieldFilter.op === "IN")?.fieldFilter.value
            .arrayValue.values.length ?? 1;
        assert.ok(filters.length * disjunctions <= 100);
        if (body.transaction) {
          const reads = transactions.get(body.transaction);
          assert.ok(reads);
          reads.push(...rows.map(({ document }) => ({ found: document })));
        }
        return Response.json([
          {
            result: {
              aggregateFields: {
                [aggs[0].alias]: { integerValue: String(rows.length) },
              },
            },
          },
        ]);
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
      if (
        !rows.length &&
        query.limit === 1 &&
        query.select?.fields?.[0]?.fieldPath === "__name__"
      )
        rows.push({ readTime: new Date(Date.now()).toISOString() });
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
      const old = get(
        pathOf(w.update?.name ?? w.delete ?? w.transform.document),
      );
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
        const revisions = fields.answerRevisions?.mapValue.fields;
        assert.deepEqual(w.updateMask.fieldPaths, [
          "answers.`" + id + "`",
          ...(revisions ? ["answerRevisions.`" + id + "`"] : []),
        ]);
        const old = get(path).fields;
        const answers = { ...old.answers.mapValue.fields, ...changes };
        put(path, {
          ...old,
          answers: { mapValue: { fields: answers } },
          ...(revisions && {
            answerRevisions: {
              mapValue: {
                fields: {
                  ...old.answerRevisions?.mapValue.fields,
                  ...revisions,
                },
              },
            },
          }),
        });
      } else if (w.updateMask) {
        const merged = { ...get(path)?.fields, ...fields };
        for (const key of w.updateMask.fieldPaths) {
          if (!(key in fields)) {
            if (key === "needsGradeReview") {
              assert.ok(path.startsWith("attempts/"));
              assert.equal(fields.status?.stringValue, "submitted");
              assert.ok(fields.score?.integerValue);
            } else if (key === "archive") {
              assert.ok(path.startsWith("tests/"));
              const old = get(path).fields;
              assert.equal(old.status.stringValue, "archived");
              assert.deepEqual(
                fields.status,
                old.archive.mapValue.fields.status,
              );
            } else
              assert.ok(
                ["nextGradeAt", "gradeRetry", "scheduleBoundary"].includes(key),
              );
            delete merged[key];
          }
        }
        for (const key of Object.keys(fields))
          assert.ok(w.updateMask.fieldPaths.includes(key));
        for (const transform of w.updateTransforms ?? []) {
          const { fieldPath, increment } = transform;
          if (fieldPath === "groupIds") {
            assert.ok(path.startsWith("users/"));
            assert.deepEqual(w.updateMask.fieldPaths, ["membershipRevision"]);
            const ids = new Set(
              merged.groupIds?.arrayValue.values?.map((v) => v.stringValue),
            );
            const { appendMissingElements, removeAllFromArray } = transform;
            for (const { stringValue } of (
              appendMissingElements ?? removeAllFromArray
            ).values) {
              if (appendMissingElements) ids.add(stringValue);
              else ids.delete(stringValue);
            }
            merged.groupIds = {
              arrayValue: {
                values: [...ids].map((stringValue) => ({ stringValue })),
              },
            };
            continue;
          }
          assert.ok(fieldPath === "leaves" || fieldPath === "exits");
          merged[fieldPath] = {
            integerValue: String(
              Number(merged[fieldPath]?.integerValue ?? 0) +
                Number(increment.integerValue),
            ),
          };
        }
        put(path, merged);
      } else {
        put(path, fields);
      }
    }
    return Response.json({
      writeResults: body.writes.map((w) =>
        w.update ? { updateTime: get(pathOf(w.update.name)).updateTime } : {},
      ),
      commitTime: new Date(Date.now()).toISOString(),
    });
  });
  return { put, get, snapshot };
}
