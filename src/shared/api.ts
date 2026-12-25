import { auth } from "./firebase";

export async function api(path: string, init: RequestInit = {}) {
  const token = await auth.currentUser?.getIdToken();
  const headers = new Headers(init.headers);
  if (token) headers.set("Authorization", `Bearer ${token}`);

  let device = localStorage.getItem("deviceId");
  if (!device) {
    device = crypto.randomUUID();
    localStorage.setItem("deviceId", device);
  }
  headers.set("X-Device", device);

  return fetch(path, { ...init, headers });
}
