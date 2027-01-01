export interface Env {
  VITE_FIREBASE_API_KEY: string;
  VITE_FIREBASE_PROJECT_ID: string;
}

export class AuthUnavailable extends Error {}
function accepted(response: Response) {
  if (
    response.status >= 500 ||
    response.status === 429 ||
    response.status === 408
  )
    throw new AuthUnavailable();
  return response.ok;
}
export async function getUser(
  request: Request,
  env: Env,
  role: "admin" | "teacher" | "student",
) {
  const header = request.headers.get("Authorization");
  if (!header?.startsWith("Bearer ")) return null;
  const token = header.slice(7);

  // 1. Token haqiqiymi?
  const lookup = await fetch(
    `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${env.VITE_FIREBASE_API_KEY}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ idToken: token }),
    },
  );
  if (!accepted(lookup)) return null;

  const { users } = (await lookup.json()) as {
    users?: { localId: string; disabled?: boolean }[];
  };
  const uid = users?.[0]?.localId;
  if (!uid || users?.[0]?.disabled) return null;

  // 2. Roli mos keladimi?
  const profile = await fetch(
    `https://firestore.googleapis.com/v1/projects/${env.VITE_FIREBASE_PROJECT_ID}/databases/(default)/documents/users/${uid}`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  if (!accepted(profile)) return null;

  const data = (await profile.json()) as {
    fields?: { role?: { stringValue?: string } };
  };

  return data.fields?.role?.stringValue === role ? { uid } : null;
}

export const getAdmin = (request: Request, env: Env) =>
  getUser(request, env, "admin");
