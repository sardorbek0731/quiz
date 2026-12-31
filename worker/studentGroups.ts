import type { ServiceEnv } from "./google";
import { firestore, firestoreRows } from "./groups";
import { membershipChange, orderedStudentRows } from "./members";
import type { GradeDoc as Doc } from "./grades";
import type { Env } from "./auth";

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
    if (!orderedStudentRows(documents, rows))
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

  async function read(path: string) {
    const response = await firestore(env, "batchGet", {
      documents: [`${root}/${path}`],
    });
    const [row] = await firestoreRows<{ found?: Doc }>(response);
    return row.found?.fields;
  }

  const user = await read(`users/${uid}`);
  const groupIds =
    user?.groupIds?.arrayValue?.values?.map((v) => v.stringValue) ?? [];

  const body = (await request.json().catch(() => null)) as {
    code?: unknown;
  } | null;
  const code = String(body?.code ?? "")
    .trim()
    .toUpperCase();
  if (!/^[A-Z2-9]{6}$/.test(code)) return fail("Guruh kodi noto'g'ri");

  const groupId = (await read(`codes/${code}`))?.groupId?.stringValue;
  if (!groupId) return fail("Guruh kodi noto'g'ri");
  const group = await read(`groups/${groupId}`);
  if (!group?.joinOpen?.booleanValue) return fail("Bu guruhga yozilish yopiq");
  if (groupIds.includes(groupId))
    return fail("Siz bu guruhga allaqachon yozilgansiz");

  const change = membershipChange(root, uid, groupId, "join");
  const saved = await firestore(env, "commit", {
    writes: [
      {
        update: {
          name: `${root}/groups/${groupId}/members/${uid}`,
          fields: {
            name: text(user?.name?.stringValue ?? ""),
            login: text(user?.login?.stringValue ?? ""),
            status: text("pending"),
          },
        },
        currentDocument: { exists: false },
      },
      change,
    ],
  });
  if (!saved.ok) return fail("Saqlanmadi, qayta urinib ko'ring", 500);

  return Response.json(
    {
      ok: true,
      membershipRevision: change.update.fields.membershipRevision.stringValue,
    },
    { status: 201 },
  );
}
