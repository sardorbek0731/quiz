// Keep only a random retry key across reloads. Never persist form credentials.
const pending = new Map<string, string>();

export function creationRequest(identity: string, exact = false) {
  const slot =
    "quiz:create:" + (exact ? identity : identity.trim().toLowerCase());
  let requestId = pending.get(slot);
  try {
    requestId ??= sessionStorage.getItem(slot) ?? crypto.randomUUID();
    sessionStorage.setItem(slot, requestId);
  } catch {
    requestId ??= crypto.randomUUID();
  }
  pending.set(slot, requestId);
  return {
    requestId,
    finish() {
      pending.delete(slot);
      try {
        sessionStorage.removeItem(slot);
      } catch {
        // Storage can be disabled in private windows.
      }
    },
  };
}
