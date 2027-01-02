import {
  hasVisibleText,
  normalizeIdentity,
  studentEmail,
  validLogin,
} from "../src/shared/identity.ts";
import { createAccount } from "./users";
import { type ServiceEnv } from "./google";
import { inviteGroup, saveApplication } from "./studentGroups";
import type { Env } from "./auth";

const fail = (error: string, status = 400) =>
  Response.json({ error }, { status });
const text = (value: string) => ({ stringValue: value });

export async function registerStudent(
  request: Request,
  env: Env & ServiceEnv,
  limits?: {
    login: (login: string) => Promise<Response | undefined>;
    invalidInvite: () => Promise<Response | undefined>;
  },
) {
  const body = (await request.json().catch(() => null)) as Record<
    string,
    unknown
  > | null;
  const name = (typeof body?.name === "string" ? body.name : "").trim();
  const login = normalizeIdentity(
    typeof body?.login === "string" ? body.login : "",
  );
  const password = typeof body?.password === "string" ? body.password : "";
  const code = (typeof body?.code === "string" ? body.code : "")
    .trim()
    .toUpperCase();

  if (!hasVisibleText(name) || name.length > 60)
    return fail("Ismingizni kiriting");
  if (!validLogin(login)) {
    return fail("Login 4-30 belgi: lotin harflari, raqam, nuqta yoki _");
  }
  if (password.length < 8) return fail("Parol kamida 8 belgi bo'lsin");
  if (!/^[A-Z2-9]{6}$/.test(code)) return fail("Guruh kodi noto'g'ri");

  const limited = await limits?.login(login);
  if (limited) return limited;

  const project = env.VITE_FIREBASE_PROJECT_ID;
  const root = `projects/${project}/databases/(default)/documents`;

  const groupId = await inviteGroup(env, root, code);

  if (!groupId) {
    const rejected = await limits?.invalidInvite();
    if (rejected) return rejected;
  }

  return createAccount(
    env,
    {
      name,
      email: studentEmail(login),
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
