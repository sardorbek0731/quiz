import { signOut } from "firebase/auth";
import { useAuth } from "./features/auth/authContext";
import { LoginPage } from "./features/auth/LoginPage";
import { auth } from "./shared/firebase";

function App() {
  const { user, profile, loading } = useAuth();

  if (loading) return <p>Yuklanmoqda...</p>;
  if (!user) return <LoginPage />;

  return (
    <div>
      <p>{profile ? `${profile.name}: ${profile.role}` : "Profil topilmadi"}</p>
      <button onClick={() => signOut(auth)}>Chiqish</button>
    </div>
  );
}

export default App;
