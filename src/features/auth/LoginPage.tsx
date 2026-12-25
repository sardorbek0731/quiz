import { useActionState } from "react";
import { signInWithEmailAndPassword } from "firebase/auth";
import { auth } from "../../shared/firebase";
import { Link } from "react-router";

async function login(_error: string, formData: FormData) {
  // login funksiyasida email qatori o'rniga:
  const value = String(formData.get("email")).trim();
  const email = value.includes("@")
    ? value
    : `${value.toLowerCase()}@student.quiz.local`;
  const password = String(formData.get("password"));

  try {
    await signInWithEmailAndPassword(auth, email, password);
    return "";
  } catch {
    return "Kirib bo'lmadi. Login yoki email, parol va internetni tekshiring.";
  }
}

export function LoginPage() {
  const [error, formAction, pending] = useActionState(login, "");

  return (
    <form action={formAction}>
      <h1>Kirish</h1>
      <input name="email" placeholder="Email yoki login" required />
      <input name="password" type="password" placeholder="Parol" required />
      <button disabled={pending}>{pending ? "Kutilmoqda..." : "Kirish"}</button>
      {error && <p>{error}</p>}
      <Link to="/register">Ro'yxatdan o'tish</Link>
    </form>
  );
}
