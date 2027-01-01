import { auth } from "./firebase";

// Brauzer xotiraga murojaatni test o‘rtasida ham cheklashi mumkin.
// Bunday paytda ochiq sahifa avvalgi qurilma bilan ishlashda davom etadi.
let device: string | undefined;
function deviceId() {
  try {
    const saved = localStorage.getItem("deviceId");
    device = saved || device || crypto.randomUUID();
    if (!saved) localStorage.setItem("deviceId", device);
  } catch {
    device ??= crypto.randomUUID();
  }
  return device;
}

export async function api(path: string, init: RequestInit = {}) {
  const token = await auth.currentUser?.getIdToken();
  const headers = new Headers(init.headers);
  if (token) headers.set("Authorization", `Bearer ${token}`);

  headers.set("X-Device", deviceId());

  return fetch(path, { ...init, headers });
}
