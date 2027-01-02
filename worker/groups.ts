import { groupArchiveBlock } from "./groupArchive";
import { hasVisibleText } from "../src/shared/identity.ts";
import type { GradeDoc } from "./grades";
import { getAccessToken, type ServiceEnv } from "./google";
import type { Env } from "./auth";

export type ReadScope = { readTime: string } | { transaction: string };

// Jadval bilan bir tranzaksiyada yoziladi. Guruhdagi o‘quvchilar
// sonidan qat’i nazar faqat bitta maydon o‘zgaradi.
export function scheduleChange(name: string) {
  return {
    update: {
      name,
      fields: { scheduleRevision: { stringValue: crypto.randomUUID() } },
    },
    updateMask: { fieldPaths: ["scheduleRevision"] },
    currentDocument: { exists: true },
  };
}

// Firestore oqimi 200 qaytib, keyingi satrda uzilish xatosi kelishi mumkin.
export async function firestoreRows<T>(response: Response): Promise<T[]> {
  if (!response.ok) throw new Error("Firestore o‘qilmadi.");
  return checkedFirestoreRows<T>(await response.json());
}

// Natija bo‘lmasa ham runQuery o‘qish vaqtini qaytaradi. Javob
// yo‘qolganida guruhni bo‘sh deb hisoblab amalni davom ettirmaymiz.
export async function queryRows(response: Response) {
  const rows = await firestoreRows<{ document?: GradeDoc; readTime?: string }>(
    response,
  );
  if (
    !rows.length ||
    rows.some((row) =>
      row.document === undefined
        ? !Number.isFinite(Date.parse(row.readTime ?? ""))
        : !row.document?.name,
    )
  )
    throw new Error("So‘rov javobi to‘liq olinmadi.");
  return rows;
}

export function checkedFirestoreRows<T>(rows: unknown): T[] {
  if (
    !Array.isArray(rows) ||
    rows.some((row) => !row || typeof row !== "object" || "error" in row)
  )
    throw new Error("Firestore javobi to‘liq o‘qilmadi.");
  return rows;
}

// Yangilash sharti buzilganini boshqa Firestore xatolaridan ajratamiz.
export async function writeConflict(response: Response) {
  if (response.status === 409 || response.status === 412) return true;
  if (response.status !== 400 && response.status !== 404) return false;
  const data = (await response.json().catch(() => null)) as {
    error?: { status?: string };
  } | null;
  return (
    data?.error?.status === "FAILED_PRECONDITION" ||
    data?.error?.status === "NOT_FOUND"
  );
}

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
function managementRevision(fields: GradeDoc["fields"]) {
  return fields.managementRevision === undefined
    ? 0
    : Number(fields.managementRevision.integerValue);
}
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

const newCode = () =>
  Array.from(
    crypto.getRandomValues(new Uint8Array(6)),
    (b) => ALPHABET[b % 32],
  ).join("");

export const rootOf = (env: Env) =>
  `projects/${env.VITE_FIREBASE_PROJECT_ID}/databases/(default)/documents`;

export async function firestore(
  env: Env & ServiceEnv,
  action: string,
  body: unknown,
  signal?: AbortSignal,
  parent = "",
) {
  const token = await getAccessToken(env);
  return fetch(
    `https://firestore.googleapis.com/v1/${rootOf(env)}${parent}:${action}`,
    {
      method: "POST",
      signal,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    },
  );
}

export async function createGroup(
  request: Request,
  env: Env & ServiceEnv,
  teacherId: string,
) {
  const body = (await request.json().catch(() => null)) as {
    name?: unknown;
    requestId?: unknown;
  } | null;
  const name = groupName(body?.name);
  if (name instanceof Response) return name;

  const requestId = body?.requestId;

  if (typeof requestId !== "string" || !uuid.test(requestId))
    return Response.json(
      { error: "Yaratish so‘rovi aniqlanmadi. Sahifani yangilang." },
      { status: 400 },
    );
  const root = rootOf(env);
  const receipt = root + "/groupCreations/" + teacherId + "_" + requestId;
  const id = crypto.randomUUID();
  const uncertain = () =>
    Response.json(
      {
        error: "Guruh yaratilgani tasdiqlanmadi. Shu nom bilan qayta urining.",
      },
      { status: 503 },
    );
  async function read(path: string) {
    const rows = await firestore(env, "batchGet", { documents: [path] })
      .then(firestoreRows<DocumentRow>)
      .catch(() => []);
    return orderedDocuments([path], rows)?.[0];
  }

  // A retry competes for the same receipt, even when its first commit is still in flight.
  for (let attempt = 0; attempt < 3; attempt++) {
    const code = newCode();
    const saved = await firestore(env, "commit", {
      writes: [
        {
          update: {
            name: receipt,
            fields: {
              groupId: { stringValue: id },
              name: { stringValue: name },
            },
          },
          currentDocument: { exists: false },
        },
        {
          update: {
            name: root + "/groups/" + id,
            fields: {
              name: { stringValue: name },
              teacherId: { stringValue: teacherId },
              code: { stringValue: code },
              joinOpen: { booleanValue: true },
              scopedActivity: { booleanValue: true },
            },
          },
          currentDocument: { exists: false },
        },
        {
          update: {
            name: root + "/codes/" + code,
            fields: { groupId: { stringValue: id } },
          },
          currentDocument: { exists: false },
        },
      ],
    }).catch(() => null);
    if (saved?.ok)
      return Response.json(
        { id, name, code, joinOpen: true, revision: 0 },
        { status: 201 },
      );

    const outcome = await read(receipt);
    if (outcome?.missing && saved && (await writeConflict(saved))) continue;
    const fields = outcome?.found?.fields;
    const original = fields?.groupId?.stringValue;
    if (!original || !uuid.test(original) || !fields.name?.stringValue)
      return uncertain();
    if (fields.name.stringValue !== name)
      return Response.json(
        { error: "Bu so‘rov boshqa guruh uchun ishlatilgan." },
        { status: 409 },
      );
    // Enrollment and code may have changed since the original confirmation.
    const group = await read(root + "/groups/" + original);
    if (group?.missing)
      return Response.json(
        { error: "Avval yaratilgan guruh endi mavjud emas." },
        { status: 409 },
      );
    const current = group?.found?.fields;
    if (
      current?.teacherId?.stringValue !== teacherId ||
      !current.name?.stringValue ||
      !current.code?.stringValue ||
      typeof current.joinOpen?.booleanValue !== "boolean"
    )
      return uncertain();
    return Response.json(
      {
        id: original,
        name: current.name.stringValue,
        code: current.code.stringValue,
        joinOpen: current.joinOpen.booleanValue,
        ...(current.archived?.booleanValue && { archived: true }),
        revision: managementRevision(current),
        resumed: true,
      },
      { status: 201 },
    );
  }
  return uncertain();
}

export async function listGroups(env: Env & ServiceEnv, teacherId: string) {
  const response = await firestore(env, "runQuery", {
    structuredQuery: {
      from: [{ collectionId: "groups" }],
      where: {
        fieldFilter: {
          field: { fieldPath: "teacherId" },
          op: "EQUAL",
          value: { stringValue: teacherId },
        },
      },
    },
  });
  const rows = await queryRows(response).catch(() => null);
  if (!rows) {
    return Response.json({ error: "Guruhlar olinmadi" }, { status: 503 });
  }

  return Response.json(
    rows.flatMap(({ document }) =>
      document
        ? [
            {
              id: document.name.split("/").pop()!,
              name: document.fields.name?.stringValue ?? "",
              code: document.fields.code.stringValue,
              joinOpen: document.fields.joinOpen.booleanValue,
              ...(document.fields.archived?.booleanValue && { archived: true }),
              revision: managementRevision(document.fields),
            },
          ]
        : [],
    ),
    { headers: { "Cache-Control": "private, no-store" } },
  );
}

function groupName(value: unknown) {
  const name = typeof value === "string" ? value.trim() : "";
  return hasVisibleText(name) && name.length <= 60
    ? name
    : Response.json(
        { error: "Guruh nomiga ko‘rinadigan matn kiriting (60 belgigacha)." },
        { status: 400 },
      );
}

export async function updateGroup(
  request: Request,
  env: Env & ServiceEnv,
  teacherId: string,
) {
  const notFound = () =>
    Response.json({ error: "Guruh topilmadi" }, { status: 404 });
  const id = new URL(request.url).searchParams.get("id") ?? "";
  if (!/^[0-9a-f-]{36}$/.test(id)) return notFound();

  const body = (await request.json().catch(() => null)) as Record<
    string,
    unknown
  > | null;
  const conflict = () =>
    Response.json(
      { error: "Guruh o‘zgargan. Ro‘yxatni yangilab, qayta tekshiring." },
      { status: 409 },
    );
  const unavailable = () =>
    Response.json(
      { error: "O‘zgarish tasdiqlanmadi. Guruh holatini qayta tekshiring." },
      { status: 503 },
    );
  const revision = body?.revision;
  if (
    typeof revision !== "number" ||
    !Number.isSafeInteger(revision) ||
    revision < 0 ||
    revision >= Number.MAX_SAFE_INTEGER
  )
    return conflict();
  const oldCode = body?.expectedCode,
    open = body?.expectedOpen;
  const archived = body?.archived;
  const moving = archived !== undefined;
  const rotate = body?.newCode === true;
  const name = body?.name === undefined ? undefined : groupName(body.name);
  if (name instanceof Response) return name;
  const rename = name !== undefined;
  if (
    body?.confirmDelete !== undefined ||
    typeof oldCode !== "string" ||
    !/^[A-Z2-9]{6}$/.test(oldCode) ||
    typeof open !== "boolean" ||
    typeof body?.requestId !== "string" ||
    !uuid.test(body.requestId) ||
    (moving
      ? typeof archived !== "boolean" ||
        body.name !== undefined ||
        body.newCode !== undefined ||
        body.joinOpen !== undefined
      : rename
        ? body.newCode !== undefined || body.joinOpen !== undefined
        : rotate
          ? body.joinOpen !== undefined
          : body.newCode !== undefined || body.joinOpen !== !open)
  )
    return Response.json({ error: "Amal noto‘g‘ri." }, { status: 400 });
  const root = rootOf(env);
  const paths = [root + "/groups/" + id, root + "/codes/" + oldCode];
  const operation = [
    body.requestId,
    oldCode,
    open,
    moving ? (archived ? "archive" : "restore") : rename ? "rename" : rotate,
  ].join(":");
  // The last operation confirms a lost reply. Older requests can never run on a later revision.
  let remaining = 3;
  while (true) {
    const rows = await firestore(env, "batchGet", {
      documents: paths,
      newTransaction: { readWrite: {} },
    })
      .then(firestoreRows<DocumentRow>)
      .catch(() => []);
    const transaction = rows[0]?.transaction;
    if (!transaction) return unavailable();
    let committed = false;
    try {
      const checked = orderedDocuments(paths, rows);
      if (!checked) return unavailable();
      const group = checked[0].found,
        mapping = checked[1].found;
      if (!group || group.fields.teacherId?.stringValue !== teacherId)
        return notFound();
      const fields = group.fields;
      const inactive = fields.archived?.booleanValue ?? false;
      const current = managementRevision(fields);
      const code = fields.code?.stringValue,
        joinOpen = fields.joinOpen?.booleanValue;
      if (
        current === revision + 1 &&
        fields.lastManagement?.stringValue === operation &&
        code &&
        typeof joinOpen === "boolean" &&
        (!moving || (inactive === archived && !joinOpen)) &&
        (!rename ||
          (fields.name?.stringValue === name &&
            code === oldCode &&
            joinOpen === open))
      )
        return Response.json({
          code,
          joinOpen,
          revision: current,
          name,
          archived,
        });
      if (moving ? inactive === archived : inactive) return conflict();
      if (current !== revision || code !== oldCode || joinOpen !== open)
        return conflict();
      if (
        !mapping?.updateTime ||
        mapping.fields.groupId?.stringValue !== id ||
        !group.updateTime
      )
        return Response.json(
          { error: "Guruh kodi mos emas. O‘zgarish saqlanmadi." },
          { status: 409 },
        );
      if (rename && fields.name?.stringValue === name)
        return Response.json(
          { error: "Guruh nomi o‘zgarmadi." },
          { status: 400 },
        );
      if (!remaining) return unavailable();
      remaining--;
      if (archived === true) {
        try {
          const reason = await groupArchiveBlock(
            env,
            group,
            transaction,
            Date.parse(checked[0].readTime ?? ""),
          );
          if (reason) return Response.json({ error: reason }, { status: 409 });
        } catch {
          return unavailable();
        }
      }
      const replaceCode = rotate || archived === true;
      const next: {
        archived?: boolean;
        name?: string;
        code: string;
        joinOpen: boolean;
        revision: number;
      } = {
        name,
        archived: typeof archived === "boolean" ? archived : undefined,
        code: replaceCode ? newCode() : code,
        joinOpen: moving ? false : rotate || rename ? open : !open,
        revision: revision + 1,
      };
      if (replaceCode && next.code === oldCode) continue;
      const updates = {
        ...(moving
          ? {
              archived: { booleanValue: archived },
              joinOpen: { booleanValue: false },
              code: { stringValue: next.code },
            }
          : rename
            ? { name: { stringValue: name } }
            : rotate
              ? { code: { stringValue: next.code } }
              : { joinOpen: { booleanValue: next.joinOpen } }),
        managementRevision: { integerValue: String(next.revision) },
        lastManagement: { stringValue: operation },
      };
      const writes: unknown[] = [
        {
          update: { name: group.name, fields: updates },
          updateMask: { fieldPaths: Object.keys(updates) },
          currentDocument: { updateTime: group.updateTime },
        },
      ];
      if (replaceCode)
        writes.push(
          // Keep the code reserved without a groupId so old invitations cannot be reused.
          {
            update: {
              name: mapping.name,
              fields: { retired: { booleanValue: true } },
            },
            currentDocument: { updateTime: mapping.updateTime },
          },
          {
            update: {
              name: root + "/codes/" + next.code,
              fields: { groupId: { stringValue: id } },
            },
            currentDocument: { exists: false },
          },
        );
      const saved = await firestore(env, "commit", {
        transaction,
        writes,
      }).catch(() => null);
      committed = !!saved?.ok;
      if (committed) return Response.json(next);
      if (!saved || !(await writeConflict(saved))) remaining = 0;
    } finally {
      if (!committed)
        await firestore(env, "rollback", { transaction }).catch(() => null);
    }
  }
}

export type DocumentRow = {
  found?: GradeDoc & { createTime?: string };
  missing?: string;
  transaction?: string;
  readTime?: string;
};

// Faqat aniq "missing" hujjat yo‘qligini bildiradi. Chala javob 404 yoki
// 412 ga aylansa, o‘quvchi oynasi tasdiqlanmagan tanlovni o‘chiradi.
export function orderedDocuments(documents: string[], rows: DocumentRow[]) {
  if (!Array.isArray(rows)) return;
  const pending = new Set(documents);
  const byName = new Map<string, DocumentRow>();
  for (const row of rows) {
    if (!row || typeof row !== "object" || "error" in row) return;
    // Tranzaksiya raqami birinchi qatorda alohida kelishi mumkin.
    if (row === rows[0] && row.transaction && !row.found && !row.missing)
      continue;
    const name = row.found?.name ?? row.missing;
    if (!name || (row.found && row.missing) || !pending.delete(name)) return;
    byName.set(name, row);
  }
  if (pending.size) return;
  return documents.map((name) => byName.get(name)!);
}
