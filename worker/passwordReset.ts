import { accountEvent } from "./accountHistory";
import {
  normalizeIdentity,
  studentEmail,
  validLogin,
} from "../src/shared/identity.ts";
import type { Env } from "./auth";
import { getAccessToken, type ServiceEnv } from "./google";
import type { GradeDoc } from "./grades";
import { firestore, writeConflict } from "./groups";
import { firstWriteTime } from "./releaseRounds";

type Account = { email?: string; disabled?: boolean; validSince?: string };
const fail = (error: string, status: number) =>
  Response.json(
    { error },
    { status, headers: { "Cache-Control": "no-store" } },
  );

export async function issueReset(
  env: Env & ServiceEnv,
  profile: GradeDoc,
  account: Account,
  login: unknown,
  lookup: () => Promise<Account | null | undefined>,
  actor: string,
) {
  const stale = () => fail("Akkaunt o‘zgardi. Ro‘yxatni yangilang.", 409);
  const unavailable = () =>
    fail("Tiklash kodi olinmadi. Bir daqiqadan so‘ng qayta urining.", 503);
  if (account.disabled)
    return fail("Bloklangan akkauntga kod berilmaydi.", 403);
  if (typeof login !== "string" || !login || !account.email) return stale();
  const student = profile.fields.role.stringValue === "student";
  if (
    student &&
    (profile.fields.login?.stringValue !== login || !validLogin(login))
  )
    return stale();
  const email = student ? studentEmail(login) : normalizeIdentity(login);
  if (normalizeIdentity(account.email) !== email) return stale();

  const now = Date.now();
  if (Number(profile.fields.resetAttemptAt?.integerValue) > now - 60000)
    return fail("Yangi kod uchun bir daqiqa kuting.", 429);
  // Reserve once per profile version. Never store the action code or password.
  const event = accountEvent(profile.name, actor, "issueReset");
  const mark = (field: string, value: number, updateTime: string) =>
    firestore(env, "commit", {
      writes: [
        {
          update: {
            name: profile.name,
            fields: { [field]: { integerValue: String(value) } },
          },
          updateMask: { fieldPaths: [field] },
          currentDocument: { updateTime },
        },
        field === "resetAttemptAt" ? event.start : event.complete,
      ],
    }).catch(() => null);
  const claim = await mark("resetAttemptAt", now, profile.updateTime);
  if (!claim?.ok)
    return claim && (await writeConflict(claim)) ? stale() : unavailable();
  const revision = await firstWriteTime(claim);
  if (!revision) return unavailable();

  const token = await getAccessToken(env).catch(() => null);
  if (!token) return unavailable();
  const result = await fetch(
    "https://identitytoolkit.googleapis.com/v1/accounts:sendOobCode",
    {
      method: "POST",
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        targetProjectId: env.VITE_FIREBASE_PROJECT_ID,
        requestType: "PASSWORD_RESET",
        email,
        returnOobLink: true,
      }),
    },
  ).catch(() => null);
  if (!result?.ok) return unavailable();
  let code: string | null;
  try {
    const data = (await result.json()) as {
      oobLink?: string;
      oobCode?: string;
      email?: string;
    };
    if (data.email !== undefined && normalizeIdentity(data.email) !== email)
      return unavailable();
    if (typeof data.oobCode === "string" && data.oobCode) code = data.oobCode;
    else {
      const link = new URL(data.oobLink ?? "");
      if (
        link.protocol !== "https:" ||
        link.searchParams.get("mode") !== "resetPassword"
      )
        return unavailable();
      code = link.searchParams.get("oobCode");
    }
  } catch {
    return unavailable();
  }
  if (!code) return unavailable();

  // Firebase issues by email. Check that it still belongs to the same UID
  // and that neither the profile nor the login state changed in flight.
  const current = await lookup();
  if (!current) return unavailable();
  if (
    current.disabled ||
    current.email !== account.email ||
    current.validSince !== account.validSince
  )
    return stale();
  const handled = await mark("resetRequestedAt", 0, revision);
  if (!handled?.ok)
    return handled && (await writeConflict(handled)) ? stale() : unavailable();
  return Response.json({ code }, { headers: { "Cache-Control": "no-store" } });
}
