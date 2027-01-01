import type { Env } from "./auth";
import type { ServiceEnv } from "./google";
import type { GradeFields } from "./grades";
import { validLogin } from "../src/shared/identity.ts";
import { readUsageDocs } from "./questionUsage";

export function studentIdentity(fields?: GradeFields) {
  if (fields?.role?.stringValue !== "student") return;
  const name = fields.name?.stringValue;
  const login = fields.login?.stringValue;
  if (
    typeof name !== "string" ||
    !name.trim() ||
    name.trim().length > 60 ||
    typeof login !== "string" ||
    !validLogin(login)
  )
    return;
  return { name: name.trim(), login };
}

// Resolve only the displayed UIDs at the roster/report snapshot. A profile
// never grants membership, and matching a name or login never joins two rows.
export async function studentProfiles(
  env: Env & ServiceEnv,
  uids: string[],
  readTime: string,
) {
  const ids = [
    ...new Set(uids.filter((uid) => /^[A-Za-z0-9]{1,128}$/.test(uid))),
  ];
  const docs = await readUsageDocs(
    env,
    ids.map((uid) => "users/" + uid),
    ["name", "login", "role"],
    { readTime },
  );
  return (uid: string) => studentIdentity(docs.get("users/" + uid));
}
