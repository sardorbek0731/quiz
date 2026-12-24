import { getAccessToken, type ServiceEnv } from "./google";
import { firestore } from "./groups";
import type { Env } from "./auth";

const fail = (error: string, status = 400) =>
  Response.json({ error }, { status });
const text = (value: string) => ({ stringValue: value });

export async function registerStudent(request: Request, env: Env & ServiceEnv) {
  const body = (await request.json().catch(() => null)) as Record<
    string,
    unknown
  > | null;
  const name = String(body?.name ?? "").trim();
  const login = String(body?.login ?? "")
    .trim()
    .toLowerCase();
  const password = String(body?.password ?? "");
  const code = String(body?.code ?? "")
    .trim()
    .toUpperCase();

  if (!name || name.length > 60) return fail("Ismingizni kiriting");
  if (!/^[a-z0-9._]{4,30}$/.test(login)) {
    return fail("Login 4-30 belgi: lotin harflari, raqam, nuqta yoki _");
  }
  if (password.length < 8) return fail("Parol kamida 8 belgi bo'lsin");
  if (!/^[A-Z2-9]{6}$/.test(code)) return fail("Guruh kodi noto'g'ri");

  const project = env.VITE_FIREBASE_PROJECT_ID;
  const root = `projects/${project}/databases/(default)/documents`;

  async function read(path: string) {
    const response = await firestore(env, "batchGet", {
      documents: [`${root}/${path}`],
    });
    if (!response.ok) throw new Error("Firestore o'qilmadi");
    const [row] = (await response.json()) as {
      found?: {
        fields: Record<
          string,
          { stringValue?: string; booleanValue?: boolean }
        >;
      };
    }[];
    return row.found?.fields;
  }

  // 1. Kod va guruhni tekshirish
  const groupId = (await read(`codes/${code}`))?.groupId?.stringValue;
  if (!groupId) return fail("Guruh kodi noto'g'ri");
  const group = await read(`groups/${groupId}`);
  if (!group?.joinOpen?.booleanValue) return fail("Bu guruhga yozilish yopiq");

  // 2. Akkaunt ochish
  const headers = {
    Authorization: `Bearer ${await getAccessToken(env)}`,
    "Content-Type": "application/json",
  };
  const accounts = `https://identitytoolkit.googleapis.com/v1/projects/${project}/accounts`;
  const created = await fetch(accounts, {
    method: "POST",
    headers,
    body: JSON.stringify({
      email: `${login}@student.quiz.local`,
      password,
      displayName: name,
    }),
  });
  if (!created.ok) return fail("Bu login band, boshqasini tanlang");
  const { localId } = (await created.json()) as { localId: string };

  // 3. Profil va ariza birga yoziladi
  const saved = await firestore(env, "commit", {
    writes: [
      {
        update: {
          name: `${root}/users/${localId}`,
          fields: {
            name: text(name),
            login: text(login),
            role: text("student"),
            groupIds: { arrayValue: { values: [text(groupId)] } },
          },
        },
      },
      {
        update: {
          name: `${root}/groups/${groupId}/members/${localId}`,
          fields: {
            name: text(name),
            login: text(login),
            status: text("pending"),
          },
        },
      },
    ],
  });

  if (!saved.ok) {
    await fetch(`${accounts}:delete`, {
      method: "POST",
      headers,
      body: JSON.stringify({ localId }),
    });
    return fail("Saqlanmadi, qayta urinib ko'ring", 500);
  }

  return Response.json({ ok: true }, { status: 201 });
}
