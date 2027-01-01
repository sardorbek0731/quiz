import { Navigate, Outlet } from "react-router";
import { useAuth, type Role } from "../features/auth/authContext";

export function ProtectedRoute({ role }: { role?: Role }) {
  const { user, profile, loading } = useAuth();

  if (loading) return <p>Yuklanmoqda...</p>;
  if (!user) return <Navigate to="/login" replace />;

  if (!profile) return null;

  if (profile.role !== role) {
    return <Navigate to={`/${profile.role}`} replace />;
  }

  return <Outlet />;
}
