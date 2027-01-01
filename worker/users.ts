import { getAccessToken, type ServiceEnv } from "./google";
import { firestore, firestoreRows } from "./groups";
import type { Env } from "./auth";
import type { GradeDoc } from "./grades";

const fail = (error: string, status = 400) =>
  Response.json({ error }, { status });

export async function createAccount(
  env: Env & ServiceEnv,
  {
    name,
    email,
    password,
    role,
  }: {
    name: string;
    email: string;
    password: string;
    role: "student" | "teacher";
  },
  save: (uid: string) => Promise<Response>,
) {
  const project = env.VITE_FIREBASE_PROJECT_ID;
  const headers = {
    Authorization: `Bearer ${await getAccessToken(env)}`,
    "Content-Type": "application/json",
  };
  const accounts = `https://identitytoolkit.googleapis.com/v1/projects/${project}/accounts`;
  const created = await fetch(accounts, {
    method: "POST",
    headers,
    body: JSON.stringify({ email, password, displayName: name }),
  });
  if (!created.ok)
    return created.status === 400
      ? fail(
          role === "student"
            ? "Login band yoki noto‘g‘ri."
            : "Email band yoki noto‘g‘ri.",
        )
      : fail("Akkaunt ochib bo‘lmadi.", 503);
  const { localId } = (await created.json()) as { localId?: string };
  if (!localId) return fail("Akkaunt tasdiqlanmadi.", 503);
  const success = () =>
    Response.json(role === "student" ? { ok: true } : { uid: localId }, {
      status: 201,
    });
  const saved = await save(localId).catch(() => null);
  if (saved?.ok) return success();
  // Yozuv saqlangan bo‘lsa ham javob uzilishi mumkin. Tasdiqlangan
  // profilga tegishli akkauntni xatolik deb o‘chirib yubormaymiz.
  const path = `projects/${project}/databases/(default)/documents/users/${localId}`;
  const uncertain = () =>
    fail("Akkaunt holati tasdiqlanmadi. Tizimga kirishni tekshiring.", 503);
  const rows = await firestore(env, "batchGet", { documents: [path] })
    .then(firestoreRows<{ found?: GradeDoc; missing?: string }>)
    .catch(() => null);
  if (rows?.length !== 1) return uncertain();
  const [row] = rows;
  if (row.found?.name === path && row.found.fields.role?.stringValue === role)
    return success();
  if (!saved || row.missing !== path || row.found) return uncertain();
  const removed = await fetch(accounts + ":delete", {
    method: "POST",
    headers,
    body: JSON.stringify({ localId }),
  });
  if (!removed.ok) return uncertain();
  return role === "student" && saved.status === 409
    ? saved
    : fail("Profil saqlanmadi. Qayta urinib ko‘ring.", 503);
}

export async function createTeacher(request: Request, env: Env & ServiceEnv) {
  const body = (await request.json().catch(() => null)) as {
    name?: unknown;
    email?: unknown;
    password?: unknown;
  } | null;

  const name = (typeof body?.name === "string" ? body.name : "").trim();
  const email = (typeof body?.email === "string" ? body.email : "").trim();
  const password = typeof body?.password === "string" ? body.password : "";

  if (!name || !email || password.length < 8) {
    return Response.json(
      { error: "Ism, email va kamida 8 belgili parol kerak" },
      { status: 400 },
    );
  }

  const root = `projects/${env.VITE_FIREBASE_PROJECT_ID}/databases/(default)/documents`;
  return createAccount(env, { name, email, password, role: "teacher" }, (uid) =>
    firestore(env, "commit", {
      writes: [
        {
          update: {
            name: root + "/users/" + uid,
            fields: {
              name: { stringValue: name },
              role: { stringValue: "teacher" },
            },
          },
          currentDocument: { exists: false },
        },
      ],
    }),
  );
}
