import { PasswordRecovery } from "./PasswordRecovery";
import { signInAddress, loginError } from "../../shared/identity";
import { useActionState } from "react";
import { signInWithEmailAndPassword } from "firebase/auth";
import { auth } from "../../shared/firebase";
import { Link } from "react-router";

async function login(
  _state: { error: string; value: string },
  formData: FormData,
) {
  const value = String(formData.get("email")).trim();
  const email = signInAddress(value);
  if (!email) return { value, error: "Login yoki emailni tekshiring." };
  const password = String(formData.get("password"));

  try {
    await signInWithEmailAndPassword(auth, email, password);
    return { value: "", error: "" };
  } catch (error) {
    return { value, error: loginError(error) };
  }
}

export function LoginPage() {
  const [{ error, value }, formAction, pending] = useActionState(login, {
    error: "",
    value: "",
  });

  return (
    <>
      <form action={formAction}>
        <h1>Kirish</h1>
        <input
          name="email"
          defaultValue={value}
          autoComplete="username"
          placeholder="Email yoki login"
          required
        />
        <input
          name="password"
          type="password"
          autoComplete="current-password"
          placeholder="Parol"
          required
        />
        <button disabled={pending}>
          {pending ? "Kutilmoqda..." : "Kirish"}
        </button>
        {error && <p>{error}</p>}
        <Link to="/register">Ro'yxatdan o'tish</Link>
      </form>
      <PasswordRecovery />
    </>
  );
}
