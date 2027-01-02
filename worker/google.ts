export interface ServiceEnv {
  FIREBASE_CLIENT_EMAIL: string;
  FIREBASE_PRIVATE_KEY: string;
  tokenScope?: { pending?: Promise<string> };
}

function base64url(text: string) {
  return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function requestToken(env: ServiceEnv) {
  const pem = env.FIREBASE_PRIVATE_KEY.replace(/\\n/g, "\n")
    .replace(/-----[^-]+-----/g, "")
    .replace(/\s/g, "");

  const key = await crypto.subtle.importKey(
    "pkcs8",
    Uint8Array.from(atob(pem), (c) => c.charCodeAt(0)),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );

  const now = Math.floor(Date.now() / 1000);
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = base64url(
    JSON.stringify({
      iss: env.FIREBASE_CLIENT_EMAIL,
      scope:
        "https://www.googleapis.com/auth/identitytoolkit https://www.googleapis.com/auth/datastore",
      aud: "https://oauth2.googleapis.com/token",
      iat: now,
      exp: now + 3600,
    }),
  );

  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    key,
    new TextEncoder().encode(`${header}.${claims}`),
  );
  const jwt = `${header}.${claims}.${base64url(String.fromCharCode(...new Uint8Array(signature)))}`;

  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    signal: AbortSignal.timeout(10000),
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: jwt,
    }),
  });
  if (!response.ok) throw new Error("Google token olinmadi");

  const data = (await response.json()) as {
    access_token?: unknown;
    expires_in?: unknown;
  } | null;
  const token = data?.access_token;
  if (typeof token !== "string" || !token.trim())
    throw new Error("Google token olinmadi");
  const seconds = data?.expires_in;
  // Without a reliable lifetime use the token only for this request.
  if (typeof seconds === "number" && Number.isFinite(seconds) && seconds > 60)
    cached = {
      email: env.FIREBASE_CLIENT_EMAIL,
      token,
      expires: (now + Math.min(seconds - 60, 3000)) * 1000,
    };
  return token;
}

let cached: { email: string; token: string; expires: number } | undefined;

export async function getAccessToken(env: ServiceEnv) {
  if (
    cached &&
    cached.email === env.FIREBASE_CLIENT_EMAIL &&
    Date.now() < cached.expires
  )
    return cached.token;
  // Only parallel reads in this invocation share an in-flight request.
  const scope = env.tokenScope;
  if (!scope) return requestToken(env);
  if (scope.pending) return scope.pending;
  scope.pending = requestToken(env);
  try {
    return await scope.pending;
  } finally {
    delete scope.pending;
  }
}
