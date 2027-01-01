import { signOut } from "firebase/auth";
import { Navigate, Outlet } from "react-router";
import { useAuth, type Role } from "../features/auth/authContext";
import { auth } from "../shared/firebase";

export function ProtectedRoute({ role }: { role?: Role }) {
  const { user, profile, loading } = useAuth();

  if (loading) return <p>Yuklanmoqda...</p>;
  if (!user) return <Navigate to="/login" replace />;

  if (!profile || !["teacher", "student", "admin"].includes(profile.role)) {
    return (
      <div>
        <p>Profil ochilmadi.</p>
        <p>
          Agar ro‘yxatdan o‘tish uzilgan bo‘lsa, chiqib, dastlabki ism, login va
          parol hamda amaldagi guruh kodi bilan qayta ro‘yxatdan o‘ting.
          O‘qituvchi akkaunti uchun administratorga murojaat qiling.
        </p>
        <button onClick={() => signOut(auth)}>Chiqish</button>
      </div>
    );
  }

  if (profile.role !== role) {
    return <Navigate to={`/${profile.role}`} replace />;
  }

  return <Outlet />;
}
