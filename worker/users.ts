import { getAccessToken, type ServiceEnv } from "./google";
import type { Env } from "./auth";

export async function createTeacher(request: Request, env: Env & ServiceEnv) {
  const body = (await request.json().catch(() => null)) as {
    name?: unknown;
    email?: unknown;
    password?: unknown;
  } | null;

  const name = String(body?.name ?? "").trim();
  const email = String(body?.email ?? "").trim();
  const password = String(body?.password ?? "");

  if (!name || !email || password.length < 8) {
    return Response.json(
      { error: "Ism, email va kamida 8 belgili parol kerak" },
      { status: 400 },
    );
  }

  const token = await getAccessToken(env);
  const headers = {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
  };
  const project = env.VITE_FIREBASE_PROJECT_ID;
  const accounts = `https://identitytoolkit.googleapis.com/v1/projects/${project}/accounts`;

  // 1. Akkaunt ochish
  const created = await fetch(accounts, {
    method: "POST",
    headers,
    body: JSON.stringify({ email, password, displayName: name }),
  });
  if (!created.ok) {
    return Response.json(
      { error: "Akkaunt ochilmadi. Email band yoki noto'g'ri bo'lishi mumkin" },
      { status: 400 },
    );
  }
  const { localId } = (await created.json()) as { localId: string };

  // 2. Profil va rol yozish
  const saved = await fetch(
    `https://firestore.googleapis.com/v1/projects/${project}/databases/(default)/documents/users/${localId}`,
    {
      method: "PATCH",
      headers,
      body: JSON.stringify({
        fields: {
          name: { stringValue: name },
          role: { stringValue: "teacher" },
        },
      }),
    },
  );

  // Profil yozilmasa, chala akkauntni o'chiramiz
  if (!saved.ok) {
    await fetch(`${accounts}:delete`, {
      method: "POST",
      headers,
      body: JSON.stringify({ localId }),
    });
    return Response.json({ error: "Profil saqlanmadi" }, { status: 500 });
  }

  return Response.json({ uid: localId }, { status: 201 });
}

export async function listTeachers(env: Env & ServiceEnv) {
  const token = await getAccessToken(env);

  const response = await fetch(
    `https://firestore.googleapis.com/v1/projects/${env.VITE_FIREBASE_PROJECT_ID}/databases/(default)/documents:runQuery`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        structuredQuery: {
          from: [{ collectionId: "users" }],
          where: {
            fieldFilter: {
              field: { fieldPath: "role" },
              op: "EQUAL",
              value: { stringValue: "teacher" },
            },
          },
        },
      }),
    },
  );
  if (!response.ok) {
    return Response.json({ error: "Ro'yxat olinmadi" }, { status: 500 });
  }

  const rows = (await response.json()) as {
    document?: { name: string; fields: { name?: { stringValue?: string } } };
  }[];

  const teachers = rows.flatMap(({ document }) =>
    document
      ? [
          {
            uid: document.name.split("/").pop()!,
            name: document.fields.name?.stringValue ?? "",
          },
        ]
      : [],
  );

  return Response.json(teachers);
}
