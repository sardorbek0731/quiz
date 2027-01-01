type Change = {
  current: () => boolean;
  verify: (password: string) => Promise<unknown>;
  save: (password: string) => Promise<void>;
  sync: () => Promise<boolean>;
};

const expired = "Sessiya o‘zgardi. Tizimga qayta kiring.";
const unknownResult =
  "Natija tasdiqlanmadi. Parolni qayta almashtirishdan oldin yangi parol bilan kirib ko‘ring.";
const changed = "Parol yangilandi.";
const signInAgain = changed + " Yangi parol bilan qayta kiring.";

function failure(error: unknown, checking: boolean) {
  switch ((error as { code?: string })?.code) {
    case "auth/invalid-credential":
    case "auth/wrong-password":
      return checking ? "Hozirgi parol noto‘g‘ri." : expired;
    case "auth/user-disabled":
      return "Akkaunt bloklangan. Administratorga murojaat qiling.";
    case "auth/user-token-expired":
    case "auth/invalid-user-token":
    case "auth/user-mismatch":
    case "auth/user-not-found":
    case "auth/requires-recent-login":
      return expired;
    case "auth/password-does-not-meet-requirements":
    case "auth/weak-password":
      return "Yangi parol xavfsizlik talablariga mos emas. Kuchliroq parol tanlang.";
    case "auth/too-many-requests":
      return "Urinishlar ko‘p. Biroz kutib, qayta urining.";
    case "auth/network-request-failed":
      return checking ? "Internet uzildi. Hozirgi parol tekshirilmadi." : null;
    default:
      return checking
        ? "Hozirgi parolni tekshirib bo‘lmadi. Keyinroq qayta urining."
        : null;
  }
}

// Do not queue a stale password form behind an operation in another tab.
export function withPasswordLock(
  uid: string,
  run: () => Promise<string>,
  locks?: LockManager,
) {
  return locks
    ? locks.request("quiz:password:" + uid, { ifAvailable: true }, (lock) =>
        lock ? run() : "Parol boshqa oynada almashtirilyapti.",
      )
    : run();
}

export async function changePassword(form: FormData, action: Change) {
  const current = form.get("current");
  const next = form.get("next");
  if (typeof current !== "string" || !current)
    return "Hozirgi parolni kiriting.";
  if (typeof next !== "string" || next.length < 8)
    return "Yangi parol kamida 8 belgidan iborat bo‘lsin.";
  if (next !== form.get("repeat")) return "Yangi parollar bir xil emas.";
  if (next === current)
    return "Yangi parol hozirgi paroldan farq qilishi kerak.";
  if (!action.current()) return expired;
  try {
    await action.verify(current);
  } catch (error) {
    return failure(error, true) ?? expired;
  }
  if (!action.current()) return expired;

  let confirmed = false;
  try {
    await action.save(next);
    confirmed = true;
  } catch (error) {
    const message = failure(error, false);
    if (message) return message;
  }
  // A lost write response must never trigger another password write.
  // A fresh credential also refreshes auth_time on this device.
  if (!action.current()) return confirmed ? signInAgain : unknownResult;
  try {
    await action.verify(next);
  } catch {
    return confirmed ? signInAgain : unknownResult;
  }
  if (!action.current()) return signInAgain;
  try {
    if (await action.sync()) return changed;
  } catch {
    // A notification failure cannot undo a confirmed password change.
  }
  return changed + " Boshqa qurilmalarga xabar yetkazilgani tasdiqlanmadi.";
}
