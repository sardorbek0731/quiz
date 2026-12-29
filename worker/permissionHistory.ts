import type { Env } from "./auth";
import type { ServiceEnv } from "./google";
import type { GradeDoc as Doc } from "./grades";
import { isId } from "./draft";
import { firestore } from "./groups";
import { historyStore, type HistoryStore } from "./historyStore";
import {
  legacyPermissionId,
  permissionInfo,
  permissionState,
} from "./permissions";

const pageSize = 10;
const missing = () =>
  Response.json({ error: "Ruxsat topilmadi." }, { status: 404 });
const stale = () =>
  Response.json(
    { error: "Ruxsat o‘zgardi. Natijalarni yangilang." },
    { status: 412 },
  );
const unavailable = () =>
  Response.json(
    { error: "Ruxsatlar tarixini yuklab bo‘lmadi. Qayta urinib ko‘ring." },
    { status: 503 },
  );

// Yangi ruxsat berish eski yozuvni arxivlash bilan birga bajariladi.
// Muddat tugashi esa hujjatga yozmasdan ham holatni o‘zgartiradi.
export function permissionRevision(slot: Doc, status?: string) {
  return [slot.name.split("/").pop(), slot.updateTime, status].join("|");
}

async function readArchive(
  env: Env & ServiceEnv,
  store: HistoryStore,
  limit: number,
  previous: Doc | undefined,
  byId: boolean,
) {
  const { testId, studentId } = store;
  const nameOrder = {
    field: { fieldPath: "__name__" },
    direction: "ASCENDING",
  };
  const query = (byId: boolean) =>
    firestore(env, "runQuery", {
      readTime: store.readTime,
      structuredQuery: {
        from: [{ collectionId: "permissionHistory" }],
        where: {
          compositeFilter: {
            op: "AND",
            filters: Object.entries({ testId, studentId }).map(
              ([fieldPath, stringValue]) => ({
                fieldFilter: {
                  field: { fieldPath },
                  op: "EQUAL",
                  value: { stringValue },
                },
              }),
            ),
          },
        },
        orderBy: byId
          ? [nameOrder]
          : [
              { field: { fieldPath: "grantedAt" }, direction: "DESCENDING" },
              { field: { fieldPath: "__name__" }, direction: "DESCENDING" },
            ],
        ...(previous && {
          startAt: {
            before: false,
            values: [
              ...(byId ? [] : [previous.fields.grantedAt]),
              { referenceValue: previous.name },
            ],
          },
        }),
        limit,
      },
    });
  // Murakkab indeks bo‘lmasa ham butun tarixni yuklamaymiz. Keyingi
  // sahifalarda birinchi so‘rov tanlagan tartib o‘zgarmaydi.
  let response = await query(byId);
  if (!previous && response.status === 400) {
    const failure = (await response.json()) as {
      error?: { status?: string; message?: string };
    };
    if (
      failure.error?.status === "FAILED_PRECONDITION" &&
      /requires an index/i.test(failure.error.message ?? "")
    ) {
      byId = true;
      response = await query(true);
    }
  }
  if (!response.ok) throw new Error("Ruxsatlar tarixi o‘qilmadi");
  const rows = (await response.json()) as { document?: Doc }[];
  const docs = rows.flatMap((row) => (row.document ? [row.document] : []));

  if (docs.length < limit) {
    if (!byId) {
      // Sana bo‘yicha so‘rov sanasiz eski ruxsatni qaytarmaydi.
      // Bunday yozuv bitta bo‘lishi mumkin va manzili oldindan ma’lum.
      const id = legacyPermissionId(testId, studentId);
      if (!docs.some((d) => d.fields.permissionId?.stringValue === id)) {
        const legacy = await store.readOne("permissionHistory/" + id);
        if (legacy && !legacy.fields.grantedAt) docs.push(legacy);
      }
    } else if (!previous) {
      const time = (doc: Doc) =>
        Date.parse(doc.fields.grantedAt?.timestampValue ?? "") || 0;
      docs.sort((a, b) => time(b) - time(a));
      byId = false;
    }
  }
  return { docs, byId };
}

export async function permissionHistory(
  request: Request,
  env: Env & ServiceEnv,
  teacherId: string,
) {
  const params = new URL(request.url).searchParams;
  const testId = params.get("testId") ?? "";
  const uid = params.get("studentId") ?? "";
  if (
    request.method !== "GET" ||
    !isId(testId) ||
    !/^[A-Za-z0-9]{1,128}$/.test(uid)
  )
    return missing();
  const cursor = params.get("cursor");
  const match = cursor?.match(/^(date|id):([\w-]{1,250})$/);
  if (cursor !== null && !match) return stale();
  try {
    const store = await historyStore(env, testId, uid);
    const test = store.testDoc?.fields;
    if (
      test?.teacherId?.stringValue !== teacherId ||
      test.status?.stringValue === "draft"
    )
      return missing();
    if (!store.readTime || !Number.isFinite(Date.parse(store.readTime)))
      return unavailable();
    const slot = await store.readOne("permissions/" + testId + "_" + uid);
    if (!slot || !store.belongs(slot.fields)) return missing();
    const attempt = slot.fields.permissionId
      ? undefined
      : await store.readOne(store.currentPath, [
          "testId",
          "studentId",
          "attemptId",
          "startedAt",
          "teacherId",
        ]);
    if (attempt && !store.belongs(attempt.fields)) return unavailable();
    const current = permissionInfo(
      permissionState(
        slot.fields,
        testId,
        uid,
        attempt?.fields,
        Date.parse(store.readTime),
      ),
    );
    if (params.get("revision") !== permissionRevision(slot, current.status))
      return stale();

    const previous = match
      ? await store.readOne("permissionHistory/" + match[2], [
          "studentId",
          "testId",
          "teacherId",
          "permissionId",
          "grantedAt",
        ])
      : undefined;
    if (
      match &&
      (!previous ||
        !store.belongs(previous.fields) ||
        previous.fields.permissionId?.stringValue !== match[2] ||
        (match[1] === "date" && !previous.fields.grantedAt?.timestampValue))
    )
      return stale();
    const items = !cursor && current.status !== "available" ? [current] : [];
    // Bitta ortiqcha yozuv keyingi sahifa borligini bildiradi.
    const limit = pageSize - items.length + 1;
    const { docs, byId } = await readArchive(
      env,
      store,
      limit,
      previous,
      match?.[1] === "id",
    );
    let nextCursor: string | null = null;
    for (const doc of docs) {
      const fields = doc.fields;
      const id = fields.permissionId?.stringValue;
      if (
        !id ||
        !store.belongs(fields) ||
        doc.name !== store.root + "/permissionHistory/" + id
      )
        return unavailable();
      if (id === current.permissionId) continue;
      if (items.length === pageSize) {
        nextCursor =
          (byId ? "id:" : "date:") + items[items.length - 1].permissionId;
        break;
      }
      items.push(permissionInfo(fields));
    }
    return Response.json(
      { items, nextCursor, byId },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch {
    return unavailable();
  }
}
