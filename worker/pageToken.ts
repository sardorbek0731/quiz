import type { ServiceEnv } from "./google";
const encode = (value: string) => new TextEncoder().encode(value);

// Har bir ro‘yxat turi va egasi uchun alohida kalit.
export async function pageKey(
  env: ServiceEnv,
  purpose: string,
  identity: string[],
) {
  const secret = await crypto.subtle.importKey(
    "raw",
    encode(env.FIREBASE_PRIVATE_KEY),
    "HKDF",
    false,
    ["deriveKey"],
  );
  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: encode("quiz/teacher/" + purpose + "/v1"),
      info: encode(JSON.stringify(identity)),
    },
    secret,
    { name: "HMAC", hash: "SHA-256", length: 256 },
    false,
    ["sign", "verify"],
  );
}
export async function signText(key: CryptoKey, body: string) {
  const sig = await crypto.subtle.sign("HMAC", key, encode(body));
  return btoa(String.fromCharCode(...new Uint8Array(sig)));
}
export async function signPage(key: CryptoKey, page: { readTime: string }) {
  const body = JSON.stringify(page);
  return (await signText(key, body)) + "." + body;
}
export async function readPage<T extends { readTime: string }>(
  key: CryptoKey,
  now: number,
  header: string | null,
) {
  if (!header || header.length > 32768) return;
  let cursor: string;
  try {
    cursor = decodeURIComponent(header);
  } catch {
    return;
  }
  if (cursor[44] !== ".") return;
  const body = cursor.slice(45);
  const signature = cursor.slice(0, 44);
  if (!/^[A-Za-z0-9+/]{43}=$/.test(signature)) return;
  const bytes = Uint8Array.from(atob(signature), (c) => c.charCodeAt(0));
  if (!(await crypto.subtle.verify("HMAC", key, bytes, encode(body)))) return;
  const page = JSON.parse(body) as T;
  const age = now - Date.parse(page.readTime);
  // Firestore readTime chegarasiga yaqinlashganda yangi hisobot talab qilinadi.
  if (age >= 0 && age < 55 * 60_000) return page;
}
