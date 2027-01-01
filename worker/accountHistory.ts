import type { Env } from "./auth";
import { getAccessToken, type ServiceEnv } from "./google";

const actions = [
  "block",
  "unblock",
  "syncBlocked",
  "syncEnabled",
  "requestReset",
  "issueReset",
] as const;
type Action = (typeof actions)[number];

// Never persist request bodies, credentials, recovery links or contact details.
export function accountEvent(profile: string, actor: string, action: Action) {
  const name =
    profile.replace("/documents/users/", "/documents/accountHistory/") +
    "/events/" +
    crypto.randomUUID();
  const fields = {
    actor: { stringValue: actor },
    action: { stringValue: action },
    at: { timestampValue: new Date(Date.now()).toISOString() },
  };
  function write(confirmed: boolean, exists: boolean) {
    return {
      update: {
        name,
        fields: { ...fields, confirmed: { booleanValue: confirmed } },
      },
      currentDocument: { exists },
    };
  }
  return {
    start: write(false, false),
    complete: write(true, true),
    instant: write(true, false),
  };
}

export async function accountHistory(
  env: Env & ServiceEnv,
  params: URLSearchParams,
) {
  const uid = params.get("history") ?? "",
    cursor = params.get("cursor");
  if (!/^[a-zA-Z0-9]{1,128}$/.test(uid) || (cursor && cursor.length > 4096))
    return Response.json({ error: "So‘rov noto‘g‘ri." }, { status: 400 });
  const path =
    "projects/" +
    env.VITE_FIREBASE_PROJECT_ID +
    "/databases/(default)/documents/accountHistory/" +
    uid +
    "/events";
  const url = new URL("https://firestore.googleapis.com/v1/" + path);
  url.searchParams.set("orderBy", "at desc, __name__ desc");
  url.searchParams.set("pageSize", "10");
  if (cursor) url.searchParams.set("pageToken", cursor);
  try {
    const response = await fetch(url.href, {
      headers: { Authorization: "Bearer " + (await getAccessToken(env)) },
    });
    if (!response.ok) throw Error();
    const data = (await response.json()) as {
      documents?: {
        name: string;
        fields: {
          actor: { stringValue: string };
          action: { stringValue: Action };
          at: { timestampValue: string };
          confirmed: { booleanValue: boolean };
        };
      }[];
      nextPageToken?: string;
    };
    if (
      !data ||
      Array.isArray(data) ||
      typeof data !== "object" ||
      (data.documents !== undefined &&
        (!Array.isArray(data.documents) || data.documents.length > 10))
    )
      throw Error();
    const events = (data.documents ?? []).map(({ name, fields }) => {
      const id = name.split("/").pop(),
        actor = fields.actor.stringValue,
        action = fields.action.stringValue,
        at = fields.at.timestampValue,
        confirmed = fields.confirmed.booleanValue;
      if (
        !id ||
        name !== path + "/" + id ||
        typeof actor !== "string" ||
        !actor ||
        !actions.includes(action) ||
        !Number.isFinite(Date.parse(at)) ||
        typeof confirmed !== "boolean"
      )
        throw Error();
      return { id, actor, action, at, confirmed };
    });
    if (
      new Set(events.map((e) => e.id)).size !== events.length ||
      (data.nextPageToken !== undefined &&
        (typeof data.nextPageToken !== "string" ||
          data.nextPageToken === cursor))
    )
      throw Error();
    return Response.json(
      { events, next: data.nextPageToken },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch {
    return Response.json(
      { error: "Tarixni yuklab bo‘lmadi." },
      { status: 503 },
    );
  }
}
