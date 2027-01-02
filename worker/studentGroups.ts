import { studentIdentity } from "./studentProfiles";
import type { ServiceEnv } from "./google";
import {
  type DocumentRow,
  orderedDocuments,
  firestore,
  firestoreRows,
  writeConflict,
} from "./groups";
import { membershipChange } from "./members";
import type { GradeDoc as Doc } from "./grades";
import { checkAccess, type Env } from "./auth";

const fail = (error: string, status = 400) =>
  Response.json({ error }, { status });
const text = (value: string) => ({ stringValue: value });

// Profil, a’zolik va keyingi test so‘rovlari bir xil vaqtga tegishli.
export async function studentSnapshot(env: Env & ServiceEnv, uid: string) {
  const root = `projects/${env.VITE_FIREBASE_PROJECT_ID}/databases/(default)/documents`;

  let readTime: string | undefined;
  async function readMany(
    paths: string[],
    fieldPaths?: string[],
    signal?: AbortSignal,
  ) {
    if (!paths.length) return new Map<string, Doc>();
    const documents = paths.map((path) => `${root}/${path}`);
    const response = await firestore(
      env,
      "batchGet",
      {
        documents,
        readTime,
        mask: fieldPaths ? { fieldPaths } : undefined,
      },
      signal,
    );
    const rows = await firestoreRows<{
      found?: Doc;
      missing?: string;
      readTime?: string;
    }>(response);
    if (!orderedDocuments(documents, rows))
      throw new Error("Ro‘yxat to‘liq olinmadi");
    readTime ??= rows[0]?.readTime;
    return new Map(
      rows.flatMap(({ found }) =>
        found ? [[found.name, found] as const] : [],
      ),
    );
  }
  const profile = await readMany(
    [`users/${uid}`],
    ["groupIds", "membershipRevision"],
  );
  const user = profile.get(`${root}/users/${uid}`);
  if (!user || !readTime) throw new Error("O‘quvchi profili olinmadi");
  const ids = [
    ...new Set(
      user.fields?.groupIds?.arrayValue?.values?.flatMap((v) =>
        v.stringValue ? [v.stringValue] : [],
      ),
    ),
  ];
  const docs = await readMany(
    ids.flatMap((id) => [`groups/${id}`, `groups/${id}/members/${uid}`]),
    ["name", "status", "scheduleRevision", "membershipId", "archived"],
  );
  const membershipIds = new Map<string, string | undefined>();
  const versions: string[] = [];
  const groups = ids.flatMap((id) => {
    const path = `${root}/groups/${id}`;
    const group = docs.get(path);
    const member = docs.get(`${path}/members/${uid}`);
    const status = member?.fields?.status?.stringValue;
    if (!group || !member || (status !== "approved" && status !== "pending"))
      return [];
    const archived = group.fields?.archived?.booleanValue === true;
    membershipIds.set(id, member.fields.membershipId?.stringValue);
    if (status === "approved")
      versions.push(
        JSON.stringify([
          id,
          member.updateTime,
          archived,
          group.fields?.scheduleRevision?.stringValue ?? "",
          group.fields?.name?.stringValue ?? "",
        ]),
      );
    return [
      {
        id,
        name: group.fields?.name?.stringValue ?? "",
        status,
        ...(archived && { archived: true }),
      },
    ];
  });
  return {
    root,
    uid,
    readTime,
    readMany,
    groups,
    versions,
    membershipIds,
    membershipRevision: user.fields?.membershipRevision?.stringValue,
  };
}

type Service = Env & ServiceEnv;
async function read(env: Service, path: string) {
  const response = await firestore(env, "batchGet", { documents: [path] });
  const rows = await firestoreRows<{ found?: Doc; missing?: string }>(response);
  const [row] = orderedDocuments([path], rows) ?? [];
  if (!row) throw new Error("Ma’lumot to‘liq olinmadi");
  return row.found;
}

export async function inviteGroup(env: Service, root: string, code: string) {
  const id = (await read(env, root + "/codes/" + code))?.fields.groupId
    ?.stringValue;
  if (!id) return;
  const group = await read(env, root + "/groups/" + id);
  if (
    group?.fields.code?.stringValue === code &&
    !group.fields.archived?.booleanValue &&
    group.fields.joinOpen?.booleanValue
  )
    return id;
}

// Akkaunt ochilishini kutayotganda guruhni qulflamaymiz. Ariza yoziladigan
// tranzaksiyada kod va yozilish holati yana tekshiriladi.
export async function saveApplication(
  env: Service,
  root: string,
  code: string,
  groupId: string,
  uid: string,
  name: string,
  login: string,
  profile: unknown,
  receipt: unknown,
) {
  const path = root + "/groups/" + groupId;
  const documents = [root + "/codes/" + code, path];
  const rows = await firestore(env, "batchGet", {
    documents,
    newTransaction: { readWrite: {} },
  })
    .then(
      firestoreRows<{ found?: Doc; missing?: string; transaction?: string }>,
    )
    .catch(() => []);
  const transaction = rows[0]?.transaction;
  const conflict = () =>
    fail(
      "Guruh yoki ariza o‘zgardi. Kodni tekshirib, qayta urinib ko‘ring.",
      409,
    );
  if (!transaction) return fail("Guruhni tekshirib bo‘lmadi.", 503);
  let committed = false;
  try {
    const checked = orderedDocuments(documents, rows);
    if (!checked) return fail("Guruhni tekshirib bo‘lmadi.", 503);
    const group = checked[1].found?.fields;
    if (
      checked[0].found?.fields.groupId?.stringValue !== groupId ||
      group?.code?.stringValue !== code ||
      group.archived?.booleanValue ||
      !group.joinOpen?.booleanValue
    )
      return conflict();
    const saved = await firestore(env, "commit", {
      transaction,
      writes: [
        profile,
        receipt,
        {
          update: {
            name: path + "/members/" + uid,
            fields: {
              name: text(name),
              login: text(login),
              status: text("pending"),
              applicationId: text(crypto.randomUUID()),
            },
          },
          currentDocument: { exists: false },
        },
      ],
    });
    committed = saved.ok;
    if (!committed)
      return (await writeConflict(saved))
        ? conflict()
        : fail("Ariza saqlanmadi.", 503);
    return saved;
  } finally {
    if (!committed)
      await firestore(env, "rollback", { transaction }).catch(() => {});
  }
}

export async function handleStudentGroups(
  request: Request,
  env: Env & ServiceEnv,
  uid: string,
) {
  if (request.method === "GET") {
    const { groups } = await studentSnapshot(env, uid);
    return Response.json(groups, {
      headers: { "Cache-Control": "private, no-store" },
    });
  }
  if (request.method !== "POST") return fail("Ruxsat etilmagan amal", 405);

  const root = `projects/${env.VITE_FIREBASE_PROJECT_ID}/databases/(default)/documents`;

  const body = (await request.json().catch(() => null)) as {
    code?: unknown;
    requestId?: unknown;
  } | null;
  const code =
    typeof body?.code === "string" ? body.code.trim().toUpperCase() : "";
  if (!/^[A-Z2-9]{6}$/.test(code)) return fail("Guruh kodi noto‘g‘ri.");
  const key = body?.requestId;
  if (
    typeof key !== "string" ||
    !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(key)
  )
    return fail("Ariza raqami topilmadi. Sahifani yangilang.");
  const paths = [
    root + "/users/" + uid,
    root + "/codes/" + code,
    root + "/groupApplications/" + uid + "_" + key,
  ];
  const unavailable = () =>
    fail("Ariza tasdiqlanmadi. Shu kod bilan qayta urining.", 503);
  const conflict = () =>
    fail("Guruh, profil yoki ariza o‘zgardi. Holatni tekshiring.", 409);
  let original: string | undefined;
  let verifyOnly = false;
  let repairing: string | undefined;
  // Reserve the final read for confirmation. Stagger competing writes to
  // the same profile, always releasing the transaction before waiting.
  const maxWrites = 8;
  for (let attempt = 0; attempt <= maxWrites; attempt++) {
    if (!verifyOnly && attempt > 0 && attempt < maxWrites) {
      const delay = Math.random() * Math.min(100, 5 * 2 ** attempt);
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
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
      const user = checked[0].found,
        receipt = checked[2].found;
      if (!user) return fail("Profil topilmadi", 404);
      checkAccess(env.attemptSession, user);
      const identity = studentIdentity(user.fields);
      if (!identity || !user.updateTime) return conflict();
      const mapping = checked[1].found?.fields.groupId?.stringValue;
      if (receipt && receipt.fields.code?.stringValue !== code)
        return conflict();
      const groupId = receipt ? receipt.fields.groupId?.stringValue : mapping;
      if (!groupId || !/^[0-9a-f-]{36}$/.test(groupId))
        return attempt || receipt
          ? conflict()
          : fail("Guruh kodi noto‘g‘ri yoki yozilish yopiq");
      const path = root + "/groups/" + groupId;
      const docs = [path, path + "/members/" + uid];
      const details = await firestore(env, "batchGet", {
        documents: docs,
        transaction,
      })
        .then(firestoreRows<DocumentRow>)
        .catch(() => []);
      const pair = orderedDocuments(docs, details);
      if (!pair) return unavailable();
      const group = pair[0].found?.fields,
        member = pair[1].found;
      if (!group) return conflict();
      if (repairing && member?.updateTime !== repairing) return conflict();
      const status = member?.fields.status?.stringValue;
      if (member && status !== "pending" && status !== "approved")
        return conflict();
      // Several windows can acknowledge the same application. Legacy
      // receipts were keyed by the original application ID. For members
      // predating that ID, createTime survives approval but not rejoining.
      const applicationId = member
        ? (member.fields.applicationId?.stringValue ??
          member.createTime ??
          member.updateTime)
        : key;
      if (
        !applicationId ||
        (receipt &&
          (!member ||
            (receipt.fields.applicationId?.stringValue ?? key) !==
              applicationId))
      )
        return conflict();
      if (
        !receipt &&
        (group.code?.stringValue !== code ||
          group.archived?.booleanValue ||
          group.joinOpen?.booleanValue !== true)
      )
        return attempt
          ? conflict()
          : fail("Guruh kodi noto‘g‘ri yoki yozilish yopiq");
      // Retry unrelated profile updates, never cross an identity or enrollment change.
      const stamp = JSON.stringify([
        identity,
        groupId,
        group.managementRevision?.integerValue,
      ]);
      if (!receipt && original && original !== stamp) return conflict();
      original = stamp;
      const ids = user.fields.groupIds;
      if (
        ids &&
        (!ids.arrayValue || ids.arrayValue.values?.some((v) => !v.stringValue))
      )
        return conflict();
      const indexed = ids?.arrayValue?.values?.some(
        (v) => v.stringValue === groupId,
      );
      const result = (membershipRevision?: string, created = false) =>
        Response.json(
          { ok: true, membershipRevision, status: status ?? "pending" },
          {
            status: created ? 201 : 200,
            headers: { "Cache-Control": "private, no-store" },
          },
        );
      if (receipt && indexed)
        return result(user.fields.membershipRevision?.stringValue);
      if (verifyOnly || attempt === maxWrites) return unavailable();
      repairing = member?.updateTime;
      const change =
        !member || !indexed
          ? membershipChange(root, uid, groupId, "join")
          : undefined;
      const writes: unknown[] = [];
      if (change)
        writes.push({
          ...change,
          currentDocument: { updateTime: user.updateTime },
        });
      if (!member) {
        writes.push({
          update: {
            name: docs[1],
            fields: {
              name: text(identity.name),
              login: text(identity.login),
              status: text("pending"),
              applicationId: text(applicationId),
            },
          },
          currentDocument: { exists: false },
        });
      }
      if (!receipt)
        writes.push({
          update: {
            name: paths[2],
            fields: {
              code: text(code),
              groupId: text(groupId),
              applicationId: text(applicationId),
            },
          },
          currentDocument: { exists: false },
        });
      const saved = await firestore(env, "commit", {
        transaction,
        writes,
      }).catch(() => null);
      committed = !!saved?.ok;
      if (committed)
        return result(
          change?.update.fields.membershipRevision.stringValue ??
            user.fields.membershipRevision?.stringValue,
          !member,
        );
      verifyOnly = !saved || !(await writeConflict(saved));
    } finally {
      if (!committed)
        await firestore(env, "rollback", { transaction }).catch(() => null);
    }
  }
  return unavailable();
}
