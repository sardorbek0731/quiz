import type { ServiceEnv } from "./google";
import type { GradeDoc as Doc } from "./grades";

export const pageSize = 25;
export type ResultSnapshot = {
  readTime: string;
  allGraded: boolean;
  releaseUnavailable: boolean;
  numbered: boolean;
};
export type Member = { uid: string; name?: string; status: string };
// Ism guruh ro‘yxatidan allaqachon olingan. Sobiq o‘quvchi nomini
// faqat uning sahifasi ochilganda o‘qiymiz.
type Page = ResultSnapshot & {
  rows: [uid: string, name: string | null, hasAttempt: boolean][];
  hasSlots: boolean;
};
const encode = (value: string) => new TextEncoder().encode(value);

// Faqat shu hisobot sahifalari uchun alohida kalit. Mijoz boshqa o‘quvchi,
// eski o‘qish vaqti yoki guruhga tegishli e’lon qarorini qo‘sha olmaydi.
async function pageKey(env: ServiceEnv, test: Doc) {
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
      salt: encode("quiz/teacher/results/v1"),
      info: encode(
        JSON.stringify([
          test.name,
          test.updateTime,
          test.fields.teacherId.stringValue,
        ]),
      ),
    },
    secret,
    { name: "HMAC", hash: "SHA-256", length: 256 },
    false,
    ["sign", "verify"],
  );
}

export async function resultPagination(
  env: ServiceEnv,
  test: Doc,
  snapshot: ResultSnapshot,
  roster: Member[],
  attempted: Set<string>,
  slots: Set<string>,
) {
  if (roster.length <= pageSize) return;
  const key = await pageKey(env, test);
  const more: Promise<string>[] = [];
  for (let start = pageSize; start < roster.length; start += pageSize) {
    const members = roster.slice(start, start + pageSize);
    const page: Page = {
      ...snapshot,
      rows: members.map(({ uid, name, status }) => [
        uid,
        status === "approved" ? (name ?? "") : null,
        attempted.has(uid),
      ]),
      hasSlots: members.some((m) => slots.has(m.uid)),
    };
    const body = JSON.stringify(page);
    more.push(
      crypto.subtle
        .sign("HMAC", key, encode(body))
        .then(
          (signature) =>
            btoa(String.fromCharCode(...new Uint8Array(signature))) +
            "." +
            body,
        ),
    );
  }
  return {
    size: pageSize,
    total: roster.length,
    more: await Promise.all(more),
  };
}

export async function readResultPage(
  env: ServiceEnv,
  test: Doc,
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
  const key = await pageKey(env, test);
  if (!(await crypto.subtle.verify("HMAC", key, bytes, encode(body)))) return;
  const page = JSON.parse(body) as Page;
  const age = now - Date.parse(page.readTime);
  // Firestore readTime chegarasiga yaqinlashganda yangi hisobot talab qilinadi.
  if (age >= 0 && age < 55 * 60_000) return page;
}
