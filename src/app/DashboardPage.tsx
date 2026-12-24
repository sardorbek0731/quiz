import { useState } from "react";
import { signOut } from "firebase/auth";
import { useAuth } from "../features/auth/authContext";
import { api } from "../shared/api";
import { auth } from "../shared/firebase";

export function DashboardPage({ title }: { title: string }) {
  const { profile } = useAuth();
  const [result, setResult] = useState("");

  async function checkApi() {
    const response = await api("/api/admin/me");
    setResult(`${response.status}: ${await response.text()}`);
  }

  return (
    <div>
      <h1>{title}</h1>
      <p>{profile?.name}</p>
      <button onClick={checkApi}>API'ni tekshirish</button>
      <p>{result}</p>
      <button onClick={() => signOut(auth)}>Chiqish</button>
    </div>
  );
}
