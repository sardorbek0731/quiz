import { accountEvent, accountHistory } from "./accountHistory";
import {
  studentEmail,
  normalizeIdentity,
  validLogin,
} from "../src/shared/identity.ts";
import { getAccessToken, type ServiceEnv } from "./google";
import { firestore, firestoreRows, orderedDocuments } from "./groups";
import { issueReset } from "./passwordReset";
import type { Env } from "./auth";

const fail = (error: string, status = 400) =>
  Response.json({ error }, { status });

type Doc = {
  name: string;
  updateTime: string;
  fields: Record<
    string,
    { stringValue?: string; integerValue?: string; booleanValue?: boolean }
  >;
};

type Identity = {
  localId: string;
  disabled?: boolean;
  email?: string;
  validSince?: string;
};
async function identities(response: Response) {
  if (!response.ok) return;
  const data = (await response.json().catch(() => null)) as {
    users?: Identity[];
  } | null;
  if (!data || typeof data !== "object" || Array.isArray(data)) return;
  const users = data.users ?? [];
  if (
    !Array.isArray(users) ||
    users.some(
      (user) =>
        !user?.localId ||
        (user.disabled !== undefined && typeof user.disabled !== "boolean") ||
        (user.validSince !== undefined &&
          (typeof user.validSince !== "string" ||
            !/^\d+$/.test(user.validSince) ||
            !Number.isSafeInteger(Number(user.validSince)))),
    )
  )
    return;
  return users;
}

export async function handleUsers(
  request: Request,
  env: Env & ServiceEnv,
  actor: string,
  authenticatedAt?: number,
) {
  const project = env.VITE_FIREBASE_PROJECT_ID;
  const root = `projects/${project}/databases/(default)/documents`;

  async function identity(action: "lookup" | "update", body: unknown) {
    return fetch(
      `https://identitytoolkit.googleapis.com/v1/projects/${project}/accounts:${action}`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${await getAccessToken(env)}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      },
    );
  }

  if (request.method === "GET") {
    const params = new URL(request.url).searchParams;
    if (params.has("history")) return accountHistory(env, params);
    const response = await firestore(env, "runQuery", {
      structuredQuery: { from: [{ collectionId: "users" }] },
    });
    if (!response.ok) throw new Error("Firestore o'qilmadi");
    const rows = await firestoreRows<{ document?: Doc }>(response);

    const users = rows.flatMap(({ document }) => {
      const role = document?.fields.role?.stringValue;
      if (!document || (role !== "teacher" && role !== "student")) return [];
      return [
        {
          revision: document.updateTime,
          resetRequested:
            Number(document.fields.resetRequestedAt?.integerValue) >
            Date.now() - 86400000,
          uid: document.name.split("/").pop()!,
          name: document.fields.name?.stringValue ?? "",
          login: document.fields.login?.stringValue ?? "",
          role,
          blocked: document.fields.blocked?.booleanValue === true,
          needsSync: false,
          identityMismatch: false,
          unavailable: true,
          validSince: "0",
        },
      ];
    });

    // Kirish holatini Auth belgilaydi. Profildagi nusxa yangilanmay qolgan bo‘lishi mumkin.
    for (let i = 0; i < users.length; i += 100) {
      const batch = users.slice(i, i + 100);
      const lookup = await identity("lookup", {
        localId: batch.map((u) => u.uid),
      });
      if (!lookup.ok) return fail("Akkauntlarni tekshirib bo‘lmadi.", 503);
      const data = await identities(lookup);
      if (!data) return fail("Akkauntlarni tekshirib bo‘lmadi.", 503);
      const accounts = new Map(data.map((a) => [a.localId, a]));
      for (const user of batch) {
        const account = accounts.get(user.uid);
        if (!account) continue;
        user.unavailable = false;
        user.validSince = account.validSince ?? "0";
        user.needsSync = user.blocked !== (account.disabled === true);
        user.blocked = account.disabled === true;
        if (user.role === "teacher") user.login = account.email ?? "";
        else
          user.identityMismatch =
            !validLogin(user.login) ||
            !account.email ||
            studentEmail(user.login) !== normalizeIdentity(account.email);
      }
    }
    return Response.json(users, {
      headers: { "Cache-Control": "private, no-store" },
    });
  }
  if (request.method !== "POST") return fail("Ruxsat etilmagan amal", 405);

  const body = (await request.json().catch(() => null)) as {
    uid?: unknown;
    action?: unknown;
    revision?: unknown;
    login?: unknown;
    validSince?: unknown;
  } | null;
  const uid = typeof body?.uid === "string" ? body.uid : "";
  const action = body?.action;
  if (
    !/^[A-Za-z0-9]{1,128}$/.test(uid) ||
    (action !== "block" &&
      action !== "unblock" &&
      action !== "issueReset" &&
      action !== "sync")
  ) {
    return fail("So'rov noto'g'ri");
  }

  const path = root + "/users/" + uid;
  const profile = async () => {
    const rows = await firestore(env, "batchGet", { documents: [path] })
      .then(firestoreRows<{ found?: Doc; missing?: string }>)
      .catch(() => []);
    return orderedDocuments([path], rows)?.[0];
  };
  const row = await profile();
  if (!row) return fail("Profilni tekshirib bo‘lmadi.", 503);
  const role = row.found?.fields.role?.stringValue;
  if (role !== "teacher" && role !== "student") {
    return fail("Foydalanuvchi topilmadi", 404);
  }

  if (action === "issueReset") {
    if (!authenticatedAt || Math.abs(Date.now() / 1000 - authenticatedAt) > 300)
      return fail(
        "Kodni olish uchun administrator hisobiga qayta kiring.",
        403,
      );
    if (!row.found?.updateTime || row.found.updateTime !== body?.revision)
      return fail("Profil o‘zgardi. Ro‘yxatni yangilang.", 409);
  }

  const uncertain = () =>
    fail("Amal tasdiqlanmadi. Ro‘yxatni yangilab tekshiring.", 503);
  async function lookup() {
    const users = await identity("lookup", { localId: [uid] })
      .then(identities)
      .catch(() => undefined);
    if (
      !users ||
      users.length > 1 ||
      (users.length && users[0].localId !== uid)
    )
      return;
    return users[0] ?? null;
  }
  let account = await lookup();
  if (account === null) return fail("Akkaunt topilmadi.", 404);
  if (!account) return uncertain();
  if (action === "issueReset") {
    if (!row.found || !body || body.validSince !== (account.validSince ?? "0"))
      return fail("Akkaunt o‘zgardi. Ro‘yxatni yangilang.", 409);
    return issueReset(env, row.found, account, body.login, lookup, actor);
  }
  const blocked =
    action === "sync" ? account.disabled === true : action === "block";
  const changing = (account.disabled === true) !== blocked;
  const event = accountEvent(
    path,
    actor,
    changing
      ? blocked
        ? "block"
        : "unblock"
      : blocked
        ? "syncBlocked"
        : "syncEnabled",
  );
  if (changing) {
    if (
      body?.validSince !== undefined &&
      body.validSince !== (account.validSince ?? "0")
    )
      return fail("Akkaunt o‘zgardi. Yangilangan holatni tekshiring.", 409);
    // Auth uses whole seconds. Invalidate even a sign-in in the block second.
    const floor = Math.max(
      Number(account.validSince ?? 0),
      Math.floor(Date.now() / 1000) + (blocked ? 1 : 0),
    );
    const started = await firestore(env, "commit", {
      writes: [event.start],
    }).catch(() => null);
    if (!started?.ok) return uncertain();
    await identity("update", {
      localId: uid,
      disableUser: blocked,
      validSince: String(floor),
    }).catch(() => null);
    // A lost update reply is ambiguous. Confirm both state and revocation.
    account = await lookup();
    if (
      !account ||
      (account.disabled === true) !== blocked ||
      Number(account.validSince ?? 0) < floor
    )
      return uncertain();
  }

  // Auth is authoritative. The profile is a notification and a transaction
  // fence for requests that passed authentication before the change.
  const since = account.validSince ?? "0";
  let current = row.found;
  const synced = () =>
    current?.fields.blocked?.booleanValue === blocked &&
    current?.fields.sessionFloor?.integerValue === since;
  for (
    let i = 0;
    i < 2 && current?.updateTime && current.fields.role?.stringValue === role;
    i++
  ) {
    if (synced()) {
      if (!changing) return Response.json({ ok: true, blocked });
      break;
    }
    if (Number(current.fields.sessionFloor?.integerValue ?? 0) > Number(since))
      break;
    const saved = await firestore(env, "commit", {
      writes: [
        {
          update: {
            name: path,
            fields: {
              blocked: { booleanValue: blocked },
              sessionFloor: { integerValue: since },
            },
          },
          updateMask: { fieldPaths: ["blocked", "sessionFloor"] },
          currentDocument: { updateTime: current.updateTime },
        },
        changing ? event.complete : event.instant,
      ],
    }).catch(() => null);
    if (saved?.ok) return Response.json({ ok: true, blocked });
    current = (await profile())?.found;
    const latest = await lookup();
    if (
      !latest ||
      (latest.disabled === true) !== blocked ||
      (latest.validSince ?? "0") !== since
    )
      return uncertain();
  }
  if (changing) {
    const logged = await firestore(env, "commit", {
      writes: [event.complete],
    }).catch(() => null);
    if (!logged?.ok) return uncertain();
  }
  if (synced()) return Response.json({ ok: true, blocked });
  return Response.json({
    ok: true,
    blocked,
    warning:
      "Kirish holati tasdiqlandi. Profildagi holatni yangilashni qayta sinab ko‘ring.",
  });
}
