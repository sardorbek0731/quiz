import { signOut } from "firebase/auth";
import { useAuth } from "../features/auth/authContext";
import { auth } from "../shared/firebase";

export function DashboardPage({ title }: { title: string }) {
  const { profile } = useAuth();

  return (
    <div>
      <h1>{title}</h1>
      <p>{profile?.name}</p>
      <button onClick={() => signOut(auth)}>Chiqish</button>
    </div>
  );
}
