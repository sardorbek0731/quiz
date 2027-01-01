import {
  firestore,
  firestoreRows,
  orderedDocuments,
  writeConflict,
  type DocumentRow,
} from "./groups";
import { getAccessToken, type ServiceEnv } from "./google";

type Role = "admin" | "teacher" | "student";
type AttemptSession = { path: string; time: number; role: Role };
export interface Env {
  attemptSession?: AttemptSession;
  VITE_FIREBASE_API_KEY: string;
  VITE_FIREBASE_PROJECT_ID: string;
}

type Service = Env & ServiceEnv;
type Account = { localId: string; disabled?: boolean; validSince?: string };
export class AuthUnavailable extends Error {}
export class SessionRejected extends Error {
  reason: "blocked" | "expired";
  constructor(reason: "blocked" | "expired") {
    super(reason);
    this.reason = reason;
  }
}

async function read(url: string, init: RequestInit) {
  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      signal: AbortSignal.timeout(10000),
    });
  } catch {
    throw new AuthUnavailable();
  }
  if (response.status >= 500 || [408, 429].includes(response.status))
    throw new AuthUnavailable();
  return response;
}

async function json<T>(response: Response): Promise<T> {
  const value = await response.json().catch(() => null);
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new AuthUnavailable();
  return value as T;
}

async function account(response: Response, expectedUid?: string) {
  const { users } = await json<{ users?: Account[] }>(response);
  if (
    !Array.isArray(users) ||
    users.length !== 1 ||
    typeof users[0]?.localId !== "string" ||
    !users[0].localId ||
    (expectedUid !== undefined && users[0].localId !== expectedUid) ||
    (users[0].disabled !== undefined && typeof users[0].disabled !== "boolean")
  )
    throw new AuthUnavailable();
  if (users[0].disabled) throw new SessionRejected("blocked");
  return users[0];
}

// Only inspect claims after Firebase has verified this exact ID token.
function authenticatedAt(token: string, uid: string) {
  try {
    const parts = token.split(".");
    if (parts.length !== 3) return;
    const payload = JSON.parse(
      atob(parts[1].replace(/-/g, "+").replace(/_/g, "/")),
    );
    if (
      payload.sub === uid &&
      Number.isSafeInteger(payload.auth_time) &&
      payload.auth_time > 0
    )
      return payload.auth_time as number;
  } catch {
    return;
  }
}

export async function session(request: Request, env: Service) {
  const header = request.headers.get("Authorization");
  if (!header?.startsWith("Bearer ")) return null;
  const token = header.slice(7);
  if (!token) return null;
  const base = "https://identitytoolkit.googleapis.com/v1/";
  const lookup = await read(
    base + "accounts:lookup?key=" + env.VITE_FIREBASE_API_KEY,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ idToken: token }),
    },
  );
  if (!lookup.ok) {
    if (lookup.status === 400) {
      const data = await json<{ error?: { message?: string } }>(lookup);
      const reason = data.error?.message;
      if (reason === "USER_DISABLED") throw new SessionRejected("blocked");
      if (
        ["TOKEN_EXPIRED", "INVALID_ID_TOKEN", "USER_NOT_FOUND"].includes(
          reason ?? "",
        )
      )
        throw new SessionRejected("expired");
    }
    if (lookup.status === 401) return null;
    throw new AuthUnavailable();
  }
  let user = await account(lookup);
  const uid = user.localId;
  const time = authenticatedAt(token, uid);
  if (!time) return null;

  // Some client lookups omit account metadata. Never assume a missing
  // revocation timestamp means the session is still valid.
  if (user.validSince == null) {
    const access = await getAccessToken(env).catch(() => null);
    if (!access) throw new AuthUnavailable();
    const admin = await read(
      base + "projects/" + env.VITE_FIREBASE_PROJECT_ID + "/accounts:lookup",
      {
        method: "POST",
        headers: {
          Authorization: "Bearer " + access,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ localId: [uid] }),
      },
    );
    if (!admin.ok) throw new AuthUnavailable();
    user = await account(admin, uid);
  }
  if (
    typeof user.validSince !== "string" ||
    !/^\d+$/.test(user.validSince) ||
    !Number.isSafeInteger(Number(user.validSince))
  )
    throw new AuthUnavailable();
  if (time < Number(user.validSince)) throw new SessionRejected("expired");
  return { uid, token, time, validSince: Number(user.validSince) };
}

// Only mirror the verified Firebase cutoff. A browser cannot select a UID
// or advance the cutoff itself. Existing listeners recheck Auth on change.
export async function syncSession(request: Request, env: Service) {
  const user = await session(request, env);
  if (!user) return new Response(null, { status: 401 });
  const now = Math.floor(Date.now() / 1000);
  if (Math.abs(now - user.time) > 300 || !/^[A-Za-z0-9]{1,128}$/.test(user.uid))
    return new Response(null, { status: 403 });
  if (Math.abs(now - user.validSince) > 300) throw new AuthUnavailable();
  const path =
    "projects/" +
    env.VITE_FIREBASE_PROJECT_ID +
    "/databases/(default)/documents/users/" +
    user.uid;
  for (let attempt = 0; attempt < 2; attempt++) {
    const rows = await firestore(env, "batchGet", {
      documents: [path],
      mask: { fieldPaths: ["role", "sessionFloor"] },
    })
      .then(firestoreRows<DocumentRow>)
      .catch(() => []);
    const doc = orderedDocuments([path], rows)?.[0].found;
    const role = doc?.fields?.role?.stringValue;
    if (
      !doc?.updateTime ||
      (role !== "admin" && role !== "teacher" && role !== "student")
    )
      throw new AuthUnavailable();
    checkAccess({ path, time: user.time, role }, doc);
    const floor = Number(doc.fields.sessionFloor?.integerValue ?? 0);
    if (floor >= user.validSince) return new Response(null, { status: 204 });
    const saved = await firestore(env, "commit", {
      writes: [
        {
          update: {
            name: path,
            fields: { sessionFloor: { integerValue: String(user.validSince) } },
          },
          currentDocument: { updateTime: doc.updateTime },
          updateMask: { fieldPaths: ["sessionFloor"] },
        },
      ],
    }).catch(() => null);
    if (saved?.ok) return new Response(null, { status: 204 });
    if (saved && !(await writeConflict(saved))) break;
  }
  throw new AuthUnavailable();
}

export async function getUser(request: Request, env: Service, role: Role) {
  const current = await session(request, env);
  if (!current) return null;
  const { uid, token } = current;
  const profile = await read(
    `https://firestore.googleapis.com/v1/projects/${env.VITE_FIREBASE_PROJECT_ID}/databases/(default)/documents/users/${encodeURIComponent(uid)}`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  if (!profile.ok) {
    if ([401, 403, 404].includes(profile.status)) return null;
    throw new AuthUnavailable();
  }
  const data = await json<{
    fields?: {
      role?: { stringValue?: string };
      sessionFloor?: { integerValue?: string };
    };
  }>(profile);
  if (!data.fields?.role?.stringValue) throw new AuthUnavailable();
  if (data.fields.role.stringValue !== role) return null;
  const attemptSession = {
    path: `projects/${env.VITE_FIREBASE_PROJECT_ID}/databases/(default)/documents/users/${uid}`,
    time: current.time,
    role,
  };
  checkAccess(attemptSession, {
    name: attemptSession.path,
    fields: data.fields,
  });
  return { uid, attemptSession };
}

// Recheck the same profile inside each student write transaction.
export function checkAccess(
  session: AttemptSession | undefined,
  doc?: {
    name: string;
    fields: {
      role?: { stringValue?: string };
      sessionFloor?: { integerValue?: string };
    };
  },
) {
  if (!session) return;
  if (doc?.name !== session.path || !doc.fields) throw new AuthUnavailable();
  const role = doc.fields.role?.stringValue;
  if (!role) throw new AuthUnavailable();
  if (role !== session.role) throw new SessionRejected("expired");
  const floor = doc.fields.sessionFloor;
  if (!floor) return;
  if (!/^\d+$/.test(floor.integerValue ?? "")) throw new AuthUnavailable();
  if (session.time < Number(floor.integerValue))
    throw new SessionRejected("expired");
}

export const getAdmin = (request: Request, env: Service) =>
  getUser(request, env, "admin");
