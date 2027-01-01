import { getAccessToken, type ServiceEnv } from "./google";
import { firestore, firestoreRows, orderedDocuments } from "./groups";
import type { Env } from "./auth";
import type { GradeDoc } from "./grades";

const fail = (error: string, status = 400) =>
  Response.json({ error }, { status });

type Account = {
  name: string;
  email: string;
  password: string;
  role: "student" | "teacher";
  requestId: unknown;
  code?: string;
};

type Identity = { localId?: string; email?: string; disabled?: boolean };

// A fresh salt prevents reusing a deleted UID. Only the original request can
// resume an incomplete creation. Neither the password nor the retry key is stored.
async function accountId(salt: string, key: string, account: Account) {
  const { role, email, name, code } = account;
  const input = JSON.stringify([salt, key, role, email, name, code]);
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(input),
  );
  return (
    salt +
    Array.from(new Uint8Array(bytes), (b) =>
      b.toString(16).padStart(2, "0"),
    ).join("")
  );
}

export async function createAccount(
  env: Env & ServiceEnv,
  account: Account,
  save: (uid: string, receipt: unknown) => Promise<Response>,
  inviteClosed = false,
) {
  const { name, email, password, role, requestId } = account;
  const key = requestId ?? crypto.randomUUID();
  if (typeof key !== "string" || !/^[a-f0-9-]{36}$/.test(key))
    return fail("So‘rov identifikatori noto‘g‘ri.");
  const uncertain = () =>
    fail(
      "Natija tasdiqlanmadi. Shu oynada dastlabki ma’lumotlar bilan qayta urining.",
      503,
    );
  const invalid = () =>
    fail(
      inviteClosed
        ? "Guruh kodi noto‘g‘ri yoki yozilish yopiq"
        : role === "student"
          ? "Login band yoki noto‘g‘ri."
          : "Email band yoki noto‘g‘ri.",
    );
  if (inviteClosed && !requestId) return invalid();

  const project = env.VITE_FIREBASE_PROJECT_ID;
  const root = `projects/${project}/databases/(default)/documents`;
  const headers = {
    Authorization: `Bearer ${await getAccessToken(env)}`,
    "Content-Type": "application/json",
  };
  const accounts = `https://identitytoolkit.googleapis.com/v1/projects/${project}/accounts`;
  const post = (suffix: string, body: unknown) =>
    fetch(accounts + suffix, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    }).catch(() => null);

  const salt = crypto.randomUUID().replaceAll("-", "");
  let uid = await accountId(salt, key, account);
  const created = inviteClosed
    ? null
    : await post("", {
        localId: uid,
        email,
        password,
        displayName: name,
      });
  const result: Identity | null = created?.ok
    ? await created.json().catch(() => null)
    : null;
  const replay = result?.localId !== uid;
  if (replay) {
    // A timeout can follow a successful Auth write. Email alone is never proof.
    const lookup = await post(":lookup", { email: [email] });
    if (!lookup?.ok) return uncertain();
    const data: { users?: Identity[] } | null = await lookup
      .json()
      .catch(() => null);
    if (!data || (data.users !== undefined && !Array.isArray(data.users)))
      return uncertain();
    const user = data.users?.[0];
    if (!user)
      return created?.status === 400 || inviteClosed ? invalid() : uncertain();
    if (
      data.users?.length !== 1 ||
      user.disabled ||
      user.email?.toLowerCase() !== email ||
      !user.localId ||
      !/^[a-f0-9]{96}$/.test(user.localId) ||
      user.localId !==
        (await accountId(user.localId.slice(0, 32), key, account))
    )
      return invalid();
    uid = user.localId;
  }

  const success = () =>
    Response.json(
      role === "student" ? { ok: true } : { uid, resumed: replay },
      { status: 201 },
    );
  const path = root + "/users/" + uid;
  const decision = root + "/accountCreations/" + uid;
  const receipt = (state: string) => ({
    update: { name: decision, fields: { state: { stringValue: state } } },
    currentDocument: { exists: false },
  });
  async function inspect() {
    const paths = [path, decision];
    const rows = await firestore(env, "batchGet", { documents: paths })
      .then(firestoreRows<{ found?: GradeDoc; missing?: string }>)
      .catch(() => []);
    const docs = orderedDocuments(paths, rows);
    if (!docs) return "unknown";
    const profile = docs[0].found?.fields;
    const state = docs[1].found?.fields?.state?.stringValue;
    if (state === "saved" && profile?.role?.stringValue === role)
      return "saved";
    if (docs[0].missing && docs[1].missing) return "pending";
    if (docs[0].missing && state === "cancelled") return "cancelled";
    return "unknown";
  }
  const cleanup = async () => {
    const removed = await post(":delete", { localId: uid });
    return removed?.ok
      ? fail("Guruh o‘zgardi. Kodni tekshirib qayta urining.", 409)
      : uncertain();
  };
  if (replay) {
    const state = await inspect();
    if (state === "saved") return success();
    if (state === "cancelled") return cleanup();
    if (state !== "pending") return uncertain();
  }
  const saved = inviteClosed
    ? null
    : await save(uid, receipt("saved")).catch(() => null);
  if (saved?.ok) return success();
  if (role === "student" && (inviteClosed || saved?.status === 409)) {
    // Compete for the same create-only document as the profile transaction.
    // Even a late commit cannot attach a profile after deletion was authorized.
    const cancelled = await firestore(env, "commit", {
      writes: [receipt("cancelled")],
    }).catch(() => null);
    if (cancelled?.ok) return cleanup();
  }
  return (await inspect()) === "saved" ? success() : uncertain();
}

export async function createTeacher(request: Request, env: Env & ServiceEnv) {
  const body = (await request.json().catch(() => null)) as {
    name?: unknown;
    email?: unknown;
    requestId?: unknown;
    password?: unknown;
  } | null;

  const name = (typeof body?.name === "string" ? body.name : "").trim();
  const email = (typeof body?.email === "string" ? body.email : "")
    .trim()
    .toLowerCase();
  const password = typeof body?.password === "string" ? body.password : "";

  if (!name || !email || password.length < 8) {
    return Response.json(
      { error: "Ism, email va kamida 8 belgili parol kerak" },
      { status: 400 },
    );
  }

  const root = `projects/${env.VITE_FIREBASE_PROJECT_ID}/databases/(default)/documents`;
  return createAccount(
    env,
    { name, email, password, role: "teacher", requestId: body?.requestId },
    (uid, receipt) =>
      firestore(env, "commit", {
        writes: [
          receipt,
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
