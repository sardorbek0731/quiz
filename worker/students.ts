import { createAccount } from "./users";
import { type ServiceEnv } from "./google";
import { inviteGroup, saveApplication } from "./studentGroups";
import type { Env } from "./auth";

const fail = (error: string, status = 400) =>
  Response.json({ error }, { status });
const text = (value: string) => ({ stringValue: value });

export async function registerStudent(request: Request, env: Env & ServiceEnv) {
  const body = (await request.json().catch(() => null)) as Record<
    string,
    unknown
  > | null;
  const name = (typeof body?.name === "string" ? body.name : "").trim();
  const login = (typeof body?.login === "string" ? body.login : "")
    .trim()
    .toLowerCase();
  const password = typeof body?.password === "string" ? body.password : "";
  const code = (typeof body?.code === "string" ? body.code : "")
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

  const groupId = await inviteGroup(env, root, code);

  return createAccount(
    env,
    {
      name,
      email: `${login}@student.quiz.local`,
      password,
      role: "student",
      code,
      requestId: body?.requestId,
    },
    (localId, receipt) =>
      saveApplication(
        env,
        root,
        code,
        groupId!,
        localId,
        name,
        login,
        {
          update: {
            name: `${root}/users/${localId}`,
            fields: {
              name: text(name),
              login: text(login),
              role: text("student"),
              groupIds: { arrayValue: { values: [text(groupId!)] } },
            },
          },
          currentDocument: { exists: false },
        },
        receipt,
      ),
    !groupId,
  );
}
