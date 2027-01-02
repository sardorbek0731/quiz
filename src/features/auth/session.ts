import { hasVisibleText } from "../../shared/identity.ts";
import type { Profile } from "./authContext";
import type { Rejection } from "../../shared/api";

type Issue =
  | Rejection
  | "offline"
  | "retrying"
  | "missing"
  | "invalid"
  | "denied";
export type View = { profile: Profile | null; issue?: Issue };
type Source = {
  check: () => Promise<boolean>;
  listen: (
    snapshot: (value: unknown, cached: boolean) => void,
    failed: (error: unknown) => void,
  ) => () => void;
  online: () => boolean;
  show: (view: View) => void;
};

// Each account owns one monitor. Generation checks also cover callbacks
// already queued before a listener was detached.
export function monitorSession(source: Source) {
  let generation = 0;
  let stopped = false;
  let delay = 1000;
  let profile: Profile | null = null;
  let unsubscribe: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let checkedAt = 0;
  let accessStamp: string | undefined;

  function detach() {
    generation++;
    clearTimeout(timer);
    unsubscribe?.();
    unsubscribe = undefined;
  }
  function stop() {
    stopped = true;
    detach();
  }
  function reject(issue: Rejection) {
    if (stopped) return;
    stop();
    source.show({ profile: null, issue });
  }
  function interrupted(error?: unknown) {
    if (stopped) return;
    const code = (error as { code?: string })?.code;
    if (code === "auth/user-disabled") return reject("blocked");
    if (
      code === "auth/user-token-expired" ||
      code === "auth/invalid-user-token"
    )
      return reject("expired");
    detach();
    const denied = code === "permission-denied" || code === "unauthenticated";
    if (denied) profile = null;
    source.show({
      profile,
      issue: denied ? "denied" : source.online() ? "retrying" : "offline",
    });
    if (source.online()) {
      timer = setTimeout(retry, delay);
      delay = Math.min(delay * 2, 30000);
    }
  }
  async function retry() {
    if (stopped) return;
    if (!source.online()) return interrupted();
    detach();
    const version = generation;
    timer = setTimeout(interrupted, 15000);
    try {
      const accepted = await source.check();
      if (version !== generation) return;
      if (!accepted) return interrupted();
      checkedAt = Date.now();
      const off = source.listen(
        (value, cached) => {
          if (version !== generation) return;
          // Local cache alone cannot establish a role or prove a missing profile.
          if (cached) {
            clearTimeout(timer);
            timer = setTimeout(interrupted, 15000);
            source.show({
              profile,
              issue: source.online() ? "retrying" : "offline",
            });
            return;
          }
          clearTimeout(timer);
          delay = 1000;
          const data = value as Partial<Profile> | undefined;
          const role = data?.role;
          if (
            !data ||
            (role !== "admin" && role !== "teacher" && role !== "student")
          ) {
            profile = null;
            source.show({
              profile,
              issue: value === undefined ? "missing" : "invalid",
            });
            return;
          }
          // A profile change prompts a fresh Firebase check. Never lock a
          // user out on the strength of a stale Firestore copy alone.
          const { sessionFloor, blocked } = data as {
            sessionFloor?: unknown;
            blocked?: unknown;
          };
          const validAccess =
            (sessionFloor === undefined ||
              (Number.isSafeInteger(sessionFloor) &&
                Number(sessionFloor) >= 0)) &&
            (blocked === undefined || typeof blocked === "boolean");
          const stamp = validAccess
            ? JSON.stringify([sessionFloor, blocked])
            : "invalid";
          const changed =
            accessStamp === undefined
              ? blocked === true || !validAccess
              : stamp !== accessStamp;
          accessStamp = stamp;
          if (changed) {
            void retry();
            return;
          }
          // An invalid display field must not unmount an ongoing attempt.
          const name = typeof data.name === "string" ? data.name.trim() : "";
          const validName = hasVisibleText(name) && name.length <= 60;
          const validRevision =
            data.membershipRevision === undefined ||
            typeof data.membershipRevision === "string";
          profile = {
            role,
            name: validName ? name : "Ism aniqlanmadi",
            ...(validRevision &&
              data.membershipRevision && {
                membershipRevision: data.membershipRevision,
              }),
          };
          if (
            !validAccess ||
            !validRevision ||
            (!validName && role !== "admin")
          )
            source.show({ profile, issue: "invalid" });
          else source.show({ profile });
        },
        (error) => {
          if (version === generation) interrupted(error);
        },
      );
      if (version === generation) unsubscribe = off;
      else off();
    } catch (error) {
      if (version === generation) interrupted(error);
    }
  }
  function resume() {
    if (Date.now() - checkedAt >= 60000) void retry();
  }
  return { retry, stop, reject, resume, offline: () => interrupted() };
}
