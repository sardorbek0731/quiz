import { useActionState } from "react";
import { signInWithEmailAndPassword } from "firebase/auth";
import { auth } from "../../shared/firebase";

async function login(_error: string, formData: FormData) {
  const email = String(formData.get("email"));
  const password = String(formData.get("password"));

  try {
    await signInWithEmailAndPassword(auth, email, password);
    return "";
  } catch {
    return "Kirib bo'lmadi. Email, parol va internetni tekshiring.";
  }
}

export function LoginPage() {
  const [error, formAction, pending] = useActionState(login, "");

  return (
    <form action={formAction}>
      <h1>Kirish</h1>
      <input name="email" type="email" placeholder="Email" required />
      <input name="password" type="password" placeholder="Parol" required />
      <button disabled={pending}>{pending ? "Kutilmoqda..." : "Kirish"}</button>
      {error && <p>{error}</p>}
    </form>
  );
}
