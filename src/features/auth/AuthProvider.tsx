import { useEffect, useState, type ReactNode } from "react";
import { onIdTokenChanged, signOut, type User } from "firebase/auth";
import { doc, onSnapshot } from "firebase/firestore";
import { auth, db } from "../../shared/firebase";
import { api, onSessionRejected } from "../../shared/api";
import { AuthContext, type AuthState } from "./authContext";
import { monitorSession, type View } from "./session";

const messages = {
  offline: "Internet aloqasi yo‘q. Ulanish tiklanganda qayta tekshiramiz.",
  retrying: "Sessiya yoki profilni tekshirib bo‘lmadi. Qayta urinyapmiz.",
  denied: "Profilni o‘qish uchun ruxsat tasdiqlanmadi. Qayta tekshiryapmiz.",
  missing: "Profil topilmadi.",
  invalid: "Profil ma’lumotlari noto‘g‘ri. Administratorga murojaat qiling.",
  expired: "Sessiya tugadi. Tizimga qayta kiring.",
  blocked:
    "Akkaunt bloklangan. Faol test vaqti davom etadi. Blokdan chiqarilgach qayta kiring.",
};

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState & Pick<View, "issue">>({
    user: null,
    profile: null,
    loading: true,
  });
  const [retry, setRetry] = useState<() => void>(() => () => {});

  useEffect(() => {
    let current: User | null = null;
    let monitor: ReturnType<typeof monitorSession> | undefined;
    let disposed = false;
    const stopAuth = onIdTokenChanged(auth, (user) => {
      if (disposed || user !== auth.currentUser) return;
      if (user && user === current && monitor) {
        monitor.resume();
        return;
      }
      monitor?.stop();
      monitor = undefined;
      current = user;
      setState({ user, profile: null, loading: !!user });
      if (!user) return;
      const next = monitorSession({
        online: () => navigator.onLine,
        check: async () => {
          const res = await api("/api/session", {
            cache: "no-store",
            signal: AbortSignal.timeout(12000),
          });
          return res.status === 204;
        },
        listen: (snapshot, failed) =>
          onSnapshot(
            doc(db, "users", user.uid),
            { includeMetadataChanges: true },
            (snap) =>
              snapshot(
                snap.data(),
                snap.metadata.fromCache || snap.metadata.hasPendingWrites,
              ),
            failed,
          ),
        show: (view) => {
          if (auth.currentUser === user && !disposed)
            setState({ user, ...view, loading: false });
        },
      });
      monitor = next;
      setRetry(() => next.retry);
      void next.retry();
    });
    const off = onSessionRejected((reason) => monitor?.reject(reason));
    const online = () => void monitor?.retry();
    const offline = () => monitor?.offline();
    const visible = () => {
      if (document.visibilityState === "visible") monitor?.resume();
    };
    window.addEventListener("online", online);
    window.addEventListener("offline", offline);
    document.addEventListener("visibilitychange", visible);
    return () => {
      disposed = true;
      monitor?.stop();
      stopAuth();
      off();
      window.removeEventListener("online", online);
      window.removeEventListener("offline", offline);
      document.removeEventListener("visibilitychange", visible);
    };
  }, []);

  const { issue, profile } = state;
  const terminal = issue === "expired" || issue === "blocked";
  return (
    <AuthContext value={state}>
      {issue && (
        <div role="status">
          <p>{messages[issue]}</p>
          {issue === "missing" && (
            <p>
              Agar ro‘yxatdan o‘tish uzilgan bo‘lsa, chiqib, dastlabki ism,
              login va parol hamda amaldagi guruh kodi bilan qayta ro‘yxatdan
              o‘ting. O‘qituvchi akkaunti uchun administratorga murojaat qiling.
            </p>
          )}
          {!terminal && <button onClick={retry}>Qayta tekshirish</button>}
          {!profile && (
            <button onClick={() => signOut(auth)}>
              {issue === "expired" ? "Qayta kirish" : "Chiqish"}
            </button>
          )}
        </div>
      )}
      {(!issue || profile) && children}
    </AuthContext>
  );
}
