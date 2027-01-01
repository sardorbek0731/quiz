import { studentIdentity } from "./studentProfiles";
import type { ServiceEnv } from "./google";
import {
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
  async function readMany(paths: string[], fieldPaths?: string[]) {
    if (!paths.length) return new Map<string, Doc>();
    const documents = paths.map((path) => `${root}/${path}`);
    const response = await firestore(env, "batchGet", {
      documents,
      readTime,
      mask: fieldPaths ? { fieldPaths } : undefined,
    });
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
    ["name", "status", "scheduleRevision"],
  );
  const versions: string[] = [];
  const groups = ids.flatMap((id) => {
    const path = `${root}/groups/${id}`;
    const group = docs.get(path);
    const member = docs.get(`${path}/members/${uid}`);
    const status = member?.fields?.status?.stringValue;
    if (!group || !member || (status !== "approved" && status !== "pending"))
      return [];
    if (status === "approved")
      versions.push(
        [
          id,
          member.updateTime,
          group.fields?.scheduleRevision?.stringValue ?? "",
        ].join(":"),
      );
    return [{ id, name: group.fields?.name?.stringValue ?? "", status }];
  });
  return {
    root,
    uid,
    readTime,
    readMany,
    groups,
    versions,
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
  receipt?: unknown,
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
      !group.joinOpen?.booleanValue
    )
      return conflict();
    const saved = await firestore(env, "commit", {
      transaction,
      writes: [
        profile,
        ...(receipt ? [receipt] : []),
        {
          update: {
            name: path + "/members/" + uid,
            fields: {
              name: text(name),
              login: text(login),
              status: text("pending"),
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

  const user = await read(env, root + "/users/" + uid);
  if (!user) return fail("Profil topilmadi", 404);
  checkAccess(env.attemptSession, user);
  const identity = studentIdentity(user.fields);
  if (!identity || !user.updateTime)
    return fail(
      "Profilni tekshirib bo‘lmadi. Administratorga murojaat qiling.",
      409,
    );
  const groupIds =
    user.fields.groupIds?.arrayValue?.values?.map((v) => v.stringValue) ?? [];

  const body = (await request.json().catch(() => null)) as {
    code?: unknown;
  } | null;
  const code = (typeof body?.code === "string" ? body.code : "")
    .trim()
    .toUpperCase();
  if (!/^[A-Z2-9]{6}$/.test(code)) return fail("Guruh kodi noto'g'ri");

  const groupId = await inviteGroup(env, root, code);
  if (!groupId) return fail("Guruh kodi noto‘g‘ri yoki yozilish yopiq");
  if (groupIds.includes(groupId))
    return fail("Siz bu guruhga allaqachon yozilgansiz");

  const change = membershipChange(root, uid, groupId, "join");
  const saved = await saveApplication(
    env,
    root,
    code,
    groupId,
    uid,
    identity.name,
    identity.login,
    { ...change, currentDocument: { updateTime: user.updateTime } },
  );
  if (!saved.ok) return saved;

  return Response.json(
    {
      ok: true,
      membershipRevision: change.update.fields.membershipRevision.stringValue,
    },
    { status: 201 },
  );
}
