import { getAccessToken, type ServiceEnv } from "./google";
import { firestore } from "./groups";
import type { Env } from "./auth";

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const fail = (error: string, status = 400) =>
  Response.json({ error }, { status });

type Doc = {
  name: string;
  fields: Record<string, { stringValue?: string; booleanValue?: boolean }>;
};

export async function handleUsers(request: Request, env: Env & ServiceEnv) {
  const project = env.VITE_FIREBASE_PROJECT_ID;
  const root = `projects/${project}/databases/(default)/documents`;

  if (request.method === "GET") {
    const response = await firestore(env, "runQuery", {
      structuredQuery: { from: [{ collectionId: "users" }] },
    });
    if (!response.ok) throw new Error("Firestore o'qilmadi");
    const rows = (await response.json()) as { document?: Doc }[];

    return Response.json(
      rows.flatMap(({ document }) => {
        const role = document?.fields.role?.stringValue;
        if (!document || role === "admin") return [];
        return [
          {
            uid: document.name.split("/").pop()!,
            name: document.fields.name?.stringValue ?? "",
            login: document.fields.login?.stringValue ?? "",
            role,
            blocked: document.fields.blocked?.booleanValue === true,
          },
        ];
      }),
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
    (action !== "block" && action !== "unblock" && action !== "password")
  ) {
    return fail("So'rov noto'g'ri");
  }

  const found = await firestore(env, "batchGet", {
    documents: [`${root}/users/${uid}`],
  });
  if (!found.ok) throw new Error("Firestore o'qilmadi");
  const [row] = (await found.json()) as { found?: Doc }[];
  const role = row.found?.fields.role?.stringValue;
  if (role !== "teacher" && role !== "student")
    return fail("Foydalanuvchi topilmadi", 404);

  const password =
    action === "password"
      ? Array.from(
          crypto.getRandomValues(new Uint8Array(10)),
          (b) => ALPHABET[b % 32],
        ).join("")
      : undefined;

  const updated = await fetch(
    `https://identitytoolkit.googleapis.com/v1/projects/${project}/accounts:update`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${await getAccessToken(env)}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(
        password
          ? { localId: uid, password }
          : { localId: uid, disableUser: action === "block" },
      ),
    },
  );
  if (!updated.ok) return fail("Bajarilmadi", 500);
  if (password) return Response.json({ password });

  const saved = await firestore(env, "commit", {
    writes: [
      {
        update: {
          name: `${root}/users/${uid}`,
          fields: { blocked: { booleanValue: action === "block" } },
        },
        updateMask: { fieldPaths: ["blocked"] },
        currentDocument: { exists: true },
      },
    ],
  });
  if (!saved.ok) return fail("Saqlanmadi, qayta urinib ko'ring", 500);
  return Response.json({ ok: true });
}
