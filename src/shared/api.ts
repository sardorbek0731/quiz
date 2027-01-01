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

export type Rejection = "expired" | "blocked";
const listeners = new Set<(reason: Rejection) => void>();
export function onSessionRejected(listener: (reason: Rejection) => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export async function api(path: string, init: RequestInit = {}) {
  const user = auth.currentUser;
  const token = await user?.getIdToken();
  if (user !== auth.currentUser) throw new Error("Akkaunt o‘zgardi");
  const headers = new Headers(init.headers);
  if (token) headers.set("Authorization", `Bearer ${token}`);

  headers.set("X-Device", deviceId());

  const response = await fetch(path, { ...init, headers });
  if (user !== auth.currentUser) throw new Error("Akkaunt o‘zgardi");
  const reason = response.headers.get("X-Session-State");
  if (
    user &&
    response.status === 401 &&
    (reason === "expired" || reason === "blocked")
  ) {
    // A late reply from before reauthentication must not close the new session.
    if ((await user.getIdToken()) !== token || auth.currentUser !== user)
      throw new Error("Sessiya yangilandi");
    for (const listener of listeners) listener(reason);
  }
  return response;
}
