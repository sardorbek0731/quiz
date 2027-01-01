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

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

const newCode = () =>
  Array.from(
    crypto.getRandomValues(new Uint8Array(6)),
    (b) => ALPHABET[b % 32],
  ).join("");

const rootOf = (env: Env) =>
  `projects/${env.VITE_FIREBASE_PROJECT_ID}/databases/(default)/documents`;

export async function firestore(
  env: Env & ServiceEnv,
  action: string,
  body: unknown,
) {
  const token = await getAccessToken(env);
  return fetch(`https://firestore.googleapis.com/v1/${rootOf(env)}:${action}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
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
  const name = (typeof body?.name === "string" ? body.name : "").trim();
  if (!name || name.length > 60) {
    return Response.json(
      { error: "Guruh nomini kiriting (60 belgigacha)" },
      { status: 400 },
    );
  }

  const requestId = body?.requestId;
  const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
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
      return Response.json({ id, name, code, joinOpen: true }, { status: 201 });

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
  if (!response.ok) {
    return Response.json({ error: "Guruhlar olinmadi" }, { status: 500 });
  }

  const rows = await firestoreRows<{
    document?: {
      name: string;
      fields: {
        name: { stringValue: string };
        code: { stringValue: string };
        joinOpen: { booleanValue: boolean };
      };
    };
  }>(response);

  return Response.json(
    rows.flatMap(({ document }) =>
      document
        ? [
            {
              id: document.name.split("/").pop()!,
              name: document.fields.name.stringValue,
              code: document.fields.code.stringValue,
              joinOpen: document.fields.joinOpen.booleanValue,
            },
          ]
        : [],
    ),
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

  const root = rootOf(env);
  const found = await firestore(env, "batchGet", {
    documents: [`${root}/groups/${id}`],
  });
  if (!found.ok) throw new Error("Firestore o'qilmadi");
  const [row] = (await found.json()) as {
    found?: {
      name: string;
      updateTime: string;
      fields: Record<string, { stringValue: string; booleanValue: boolean }>;
    };
  }[];
  const group = row.found;
  if (group?.fields.teacherId.stringValue !== teacherId) return notFound();

  const body = (await request.json().catch(() => null)) as {
    expectedCode?: unknown;
    expectedOpen?: unknown;
    joinOpen?: unknown;
    newCode?: unknown;
  } | null;

  const oldCode = group.fields.code.stringValue;
  const conflict = () =>
    Response.json(
      { error: "Guruh o‘zgargan. Ro‘yxatni yangilab, qayta tekshiring." },
      { status: 409 },
    );
  if (
    body?.expectedCode !== oldCode ||
    body?.expectedOpen !== group.fields.joinOpen.booleanValue
  )
    return conflict();
  if ((body?.newCode === true) === (typeof body?.joinOpen === "boolean"))
    return Response.json({ error: "Amal noto‘g‘ri." }, { status: 400 });
  let code = oldCode;
  if (body.newCode === true) {
    do code = newCode();
    while (code === oldCode);
  }
  const joinOpen =
    typeof body?.joinOpen === "boolean"
      ? body.joinOpen
      : group.fields.joinOpen.booleanValue;

  const writes: unknown[] = [
    {
      update: {
        name: group.name,
        fields: {
          code: { stringValue: code },
          joinOpen: { booleanValue: joinOpen },
        },
      },
      updateMask: { fieldPaths: ["code", "joinOpen"] },
      currentDocument: { updateTime: group.updateTime },
    },
  ];
  // Eski kod o'chadi, yangisi yoziladi
  if (code !== oldCode) {
    writes.push(
      { delete: `${root}/codes/${oldCode}` },
      {
        update: {
          name: `${root}/codes/${code}`,
          fields: { groupId: { stringValue: id } },
        },
        currentDocument: { exists: false },
      },
    );
  }

  const saved = await firestore(env, "commit", { writes });
  if (!saved.ok) {
    if (await writeConflict(saved)) return conflict();
    return Response.json(
      { error: "Saqlanmadi, qayta urinib ko'ring" },
      { status: 500 },
    );
  }
  return Response.json({ code, joinOpen });
}

export type DocumentRow = {
  found?: GradeDoc;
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
