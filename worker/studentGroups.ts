import type { ServiceEnv } from "./google";
import { firestore } from "./groups";
import type { Env } from "./auth";

const fail = (error: string, status = 400) =>
  Response.json({ error }, { status });
const text = (value: string) => ({ stringValue: value });

type Fields = Record<
  string,
  {
    stringValue?: string;
    booleanValue?: boolean;
    arrayValue?: { values?: { stringValue: string }[] };
  }
>;

export async function handleStudentGroups(
  request: Request,
  env: Env & ServiceEnv,
  uid: string,
) {
  const root = `projects/${env.VITE_FIREBASE_PROJECT_ID}/databases/(default)/documents`;

  async function read(path: string) {
    const response = await firestore(env, "batchGet", {
      documents: [`${root}/${path}`],
    });
    if (!response.ok) throw new Error("Firestore o'qilmadi");
    const [row] = (await response.json()) as { found?: { fields: Fields } }[];
    return row.found?.fields;
  }

  const user = await read(`users/${uid}`);
  const groupIds =
    user?.groupIds?.arrayValue?.values?.map((v) => v.stringValue) ?? [];

  if (request.method === "GET") {
    const groups = await Promise.all(
      groupIds.map(async (id) => {
        const [group, member] = await Promise.all([
          read(`groups/${id}`),
          read(`groups/${id}/members/${uid}`),
        ]);
        return group && member
          ? {
              id,
              name: group.name.stringValue,
              status: member.status.stringValue,
            }
          : null;
      }),
    );
    return Response.json(groups.filter(Boolean));
  }

  if (request.method !== "POST") return fail("Ruxsat etilmagan amal", 405);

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
      {
        transform: {
          document: `${root}/users/${uid}`,
          fieldTransforms: [
            {
              fieldPath: "groupIds",
              appendMissingElements: { values: [text(groupId)] },
            },
          ],
        },
      },
    ],
  });
  if (!saved.ok) return fail("Saqlanmadi, qayta urinib ko'ring", 500);

  return Response.json({ ok: true }, { status: 201 });
}
