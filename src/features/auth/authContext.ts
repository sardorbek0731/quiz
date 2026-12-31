import { createContext, useContext } from "react";
import type { User } from "firebase/auth";

export type Role = "admin" | "teacher" | "student";

export interface Profile {
  name: string;
  role: Role;
  membershipRevision?: string;
}

export interface AuthState {
  user: User | null;
  profile: Profile | null;
  loading: boolean;
}

export const AuthContext = createContext<AuthState | null>(null);

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context)
    throw new Error("useAuth AuthProvider ichida ishlatilishi kerak");
  return context;
}
