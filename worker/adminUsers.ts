import { getAccessToken, type ServiceEnv } from "./google";
import { firestore, firestoreRows } from "./groups";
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

  async function identity(action: "lookup" | "update", body: unknown) {
    return fetch(
      `https://identitytoolkit.googleapis.com/v1/projects/${project}/accounts:${action}`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${await getAccessToken(env)}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      },
    );
  }

  if (request.method === "GET") {
    const response = await firestore(env, "runQuery", {
      structuredQuery: { from: [{ collectionId: "users" }] },
    });
    if (!response.ok) throw new Error("Firestore o'qilmadi");
    const rows = await firestoreRows<{ document?: Doc }>(response);

    const users = rows.flatMap(({ document }) => {
      const role = document?.fields.role?.stringValue;
      if (!document || (role !== "teacher" && role !== "student")) return [];
      return [
        {
          uid: document.name.split("/").pop()!,
          name: document.fields.name?.stringValue ?? "",
          login: document.fields.login?.stringValue ?? "",
          role,
          blocked: false,
          unavailable: true,
        },
      ];
    });

    // Kirish holatini Auth belgilaydi. Profildagi nusxa yangilanmay qolgan bo‘lishi mumkin.
    for (let i = 0; i < users.length; i += 100) {
      const batch = users.slice(i, i + 100);
      const lookup = await identity("lookup", {
        localId: batch.map((u) => u.uid),
      });
      if (!lookup.ok) return fail("Akkauntlarni tekshirib bo‘lmadi.", 503);
      const data = (await lookup.json()) as {
        users?: { localId: string; email?: string; disabled?: boolean }[];
      };
      const accounts = new Map(data.users?.map((a) => [a.localId, a]));
      for (const user of batch) {
        const account = accounts.get(user.uid);
        if (!account) continue;
        user.unavailable = false;
        user.blocked = account.disabled === true;
        if (user.role === "teacher") user.login = account.email ?? "";
      }
    }
    return Response.json(users, {
      headers: { "Cache-Control": "private, no-store" },
    });
  }
  if (request.method !== "POST") return fail("Ruxsat etilmagan amal", 405);

  const body = (await request.json().catch(() => null)) as {
    uid?: unknown;
    action?: unknown;
  } | null;
  const uid = typeof body?.uid === "string" ? body.uid : "";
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
  if (role !== "teacher" && role !== "student") {
    return fail("Foydalanuvchi topilmadi", 404);
  }

  const password =
    action === "password"
      ? Array.from(
          crypto.getRandomValues(new Uint8Array(10)),
          (b) => ALPHABET[b % 32],
        ).join("")
      : undefined;

  const updated = await identity(
    "update",
    password
      ? { localId: uid, password }
      : { localId: uid, disableUser: action === "block" },
  );
  if (!updated.ok) return fail("Bajarilmadi", 500);
  if (password)
    return Response.json(
      { password },
      { headers: { "Cache-Control": "no-store" } },
    );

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
