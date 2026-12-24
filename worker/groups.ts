import { getAccessToken, type ServiceEnv } from "./google";
import type { Env } from "./auth";

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export async function firestore(
  env: Env & ServiceEnv,
  action: string,
  body: unknown,
) {
  const token = await getAccessToken(env);
  return fetch(
    `https://firestore.googleapis.com/v1/projects/${env.VITE_FIREBASE_PROJECT_ID}/databases/(default)/documents:${action}`,
    {
      method: "POST",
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
  } | null;
  const name = String(body?.name ?? "").trim();
  if (!name || name.length > 60) {
    return Response.json(
      { error: "Guruh nomini kiriting (60 belgigacha)" },
      { status: 400 },
    );
  }

  const id = crypto.randomUUID();
  const code = Array.from(
    crypto.getRandomValues(new Uint8Array(6)),
    (b) => ALPHABET[b % 32],
  ).join("");
  const root = `projects/${env.VITE_FIREBASE_PROJECT_ID}/databases/(default)/documents`;

  // Guruh va kod birga yoziladi; kod band bo'lsa, ikkalasi ham yozilmaydi
  const response = await firestore(env, "commit", {
    writes: [
      {
        update: {
          name: `${root}/groups/${id}`,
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
          name: `${root}/codes/${code}`,
          fields: { groupId: { stringValue: id } },
        },
        currentDocument: { exists: false },
      },
    ],
  });
  if (!response.ok) {
    return Response.json(
      { error: "Guruh yaratilmadi, qayta urinib ko'ring" },
      { status: 500 },
    );
  }

  return Response.json({ id, name, code }, { status: 201 });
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

  const rows = (await response.json()) as {
    document?: {
      name: string;
      fields: { name: { stringValue: string }; code: { stringValue: string } };
    };
  }[];

  return Response.json(
    rows.flatMap(({ document }) =>
      document
        ? [
            {
              id: document.name.split("/").pop()!,
              name: document.fields.name.stringValue,
              code: document.fields.code.stringValue,
            },
          ]
        : [],
    ),
  );
}
