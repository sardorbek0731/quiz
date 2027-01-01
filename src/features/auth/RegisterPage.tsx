import { creationRequest } from "../../shared/creationRequest";
import { useActionState } from "react";
import { signInWithEmailAndPassword } from "firebase/auth";
import { Link } from "react-router";
import { auth } from "../../shared/firebase";

async function register(_state: unknown, formData: FormData) {
  const { password, ...values } = Object.fromEntries(formData) as Record<
    string,
    string
  >;
  const login = values.login.trim().toLowerCase();

  try {
    const creation = creationRequest("student:" + login);
    const response = await fetch("/api/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...values,
        password,
        requestId: creation.requestId,
      }),
    });
    if (response.ok) creation.finish();
    if (!response.ok) {
      const data = (await response.json()) as { error: string };
      return { error: data.error, values };
    }
  } catch {
    return {
      error: "Natija tasdiqlanmadi. Shu oynada dastlabki ma’lumotlar bilan qayta urining.",
      values,
    };
  }
  try {
    await signInWithEmailAndPassword(
      auth,
      `${login}@student.quiz.local`,
      password,
    );
    return { error: "", values };
  } catch {
    return {
      error: "Akkaunt ochildi. Login va dastlabki parol bilan tizimga kiring.",
      values,
    };
  }
}

export function RegisterPage() {
  const [state, formAction, pending] = useActionState(register, {
    error: "",
    values: {} as Record<string, string>,
  });

  return (
    <form action={formAction}>
      <h1>Ro'yxatdan o'tish</h1>
      <input
        name="name"
        placeholder="Ism familiya"
        defaultValue={state.values.name}
        maxLength={60}
        required
      />
      <input
        name="login"
        placeholder="Login (ali.valiyev)"
        defaultValue={state.values.login}
        required
      />
      <input
        name="password"
        type="password"
        placeholder="Parol (kamida 8 belgi)"
        minLength={8}
        autoComplete="new-password"
        required
      />
      <input
        name="code"
        placeholder="Guruh kodi"
        defaultValue={state.values.code}
        maxLength={6}
        required
      />
      <button disabled={pending}>
        {pending ? "Kutilmoqda..." : "Ro'yxatdan o'tish"}
      </button>
      {state.error && <p>{state.error}</p>}
      <Link to="/login">Akkauntim bor</Link>
    </form>
  );
}
