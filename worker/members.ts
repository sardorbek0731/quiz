import { getAccessToken, type ServiceEnv } from "./google";
import { firestore } from "./groups";
import type { Env } from "./auth";

const fail = (error: string, status = 400) =>
  Response.json({ error }, { status });

export async function handleMembers(
  request: Request,
  env: Env & ServiceEnv,
  teacherId: string,
) {
  const groupId = new URL(request.url).searchParams.get("groupId") ?? "";
  if (!/^[0-9a-f-]{36}$/.test(groupId)) return fail("Guruh topilmadi", 404);

  const root = `projects/${env.VITE_FIREBASE_PROJECT_ID}/databases/(default)/documents`;

  // Guruh shu o'qituvchinikimi?
  const found = await firestore(env, "batchGet", {
    documents: [`${root}/groups/${groupId}`],
  });
  if (!found.ok) return fail("Guruh o'qilmadi", 500);
  const [group] = (await found.json()) as {
    found?: { fields: { teacherId: { stringValue: string } } };
  }[];
  if (group.found?.fields.teacherId.stringValue !== teacherId) {
    return fail("Guruh topilmadi", 404);
  }

  if (request.method === "GET") {
    const response = await fetch(
      `https://firestore.googleapis.com/v1/${root}/groups/${groupId}/members?pageSize=300`,
      { headers: { Authorization: `Bearer ${await getAccessToken(env)}` } },
    );
    if (!response.ok) return fail("Ro'yxat olinmadi", 500);

    const { documents = [] } = (await response.json()) as {
      documents?: {
        name: string;
        fields: Record<string, { stringValue: string }>;
      }[];
    };
    return Response.json(
      documents.map((document) => ({
        uid: document.name.split("/").pop(),
        name: document.fields.name.stringValue,
        login: document.fields.login.stringValue,
        status: document.fields.status.stringValue,
      })),
    );
  }

  if (request.method !== "POST") return fail("Ruxsat etilmagan amal", 405);

  const body = (await request.json().catch(() => null)) as {
    uid?: unknown;
    action?: unknown;
  } | null;
  const uid = String(body?.uid ?? "");
  const action = body?.action;
  if (
    !/^[A-Za-z0-9]{1,128}$/.test(uid) ||
    (action !== "approve" && action !== "remove")
  ) {
    return fail("So'rov noto'g'ri");
  }

  const member = `${root}/groups/${groupId}/members/${uid}`;
  const writes =
    action === "approve"
      ? [
          {
            update: {
              name: member,
              fields: { status: { stringValue: "approved" } },
            },
            updateMask: { fieldPaths: ["status"] },
            currentDocument: { exists: true },
          },
        ]
      : [
          { delete: member, currentDocument: { exists: true } },
          {
            transform: {
              document: `${root}/users/${uid}`,
              fieldTransforms: [
                {
                  fieldPath: "groupIds",
                  removeAllFromArray: { values: [{ stringValue: groupId }] },
                },
              ],
            },
          },
        ];

  const saved = await firestore(env, "commit", { writes });
  if (!saved.ok) return fail("Bajarilmadi, sahifani yangilang", 500);
  return Response.json({ ok: true });
}
