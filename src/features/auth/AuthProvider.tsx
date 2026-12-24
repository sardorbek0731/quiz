import { useEffect, useState, type ReactNode } from "react";
import { onAuthStateChanged } from "firebase/auth";
import { doc, onSnapshot } from "firebase/firestore";
import { auth, db } from "../../shared/firebase";
import { AuthContext, type AuthState, type Profile } from "./authContext";

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>({
    user: null,
    profile: null,
    loading: true,
  });

  useEffect(() => {
    let stopProfile: (() => void) | undefined;

    const stopAuth = onAuthStateChanged(auth, (user) => {
      stopProfile?.();

      if (!user) {
        setState({ user: null, profile: null, loading: false });
        return;
      }

      setState({ user, profile: null, loading: true });
      stopProfile = onSnapshot(
        doc(db, "users", user.uid),
        (snap) => {
          const profile = (snap.data() as Profile | undefined) ?? null;
          setState({ user, profile, loading: false });
        },
        () => setState({ user, profile: null, loading: false }),
      );
    });

    return () => {
      stopProfile?.();
      stopAuth();
    };
  }, []);

  return <AuthContext value={state}>{children}</AuthContext>;
}
