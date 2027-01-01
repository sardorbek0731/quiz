import { normalizeIdentity, validTeacherEmail } from "../../shared/identity";
import { creationRequest } from "../../shared/creationRequest";
import { useActionState, useState } from "react";
import { UserList } from "./UserList";
import { signOut } from "firebase/auth";
import { api } from "../../shared/api";
import { auth } from "../../shared/firebase";
import { ChangePassword } from "../auth/ChangePassword";

async function createTeacher(_message: string, formData: FormData) {
  try {
    const email = normalizeIdentity(String(formData.get("email")));
    if (!validTeacherEmail(email))
      return "O‘qituvchi uchun haqiqiy email kiriting.";
    const creation = creationRequest("teacher:" + email);
    formData.set("requestId", creation.requestId);
    const response = await api("/api/admin/teachers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(Object.fromEntries(formData)),
    });
    if (response.ok) {
      const { resumed } = await response.json();
      creation.finish();
      return resumed
        ? "Akkaunt yaratildi. Birinchi so‘rovdagi parol saqlangan."
        : "O'qituvchi yaratildi ✅";
    }

    const data = (await response.json()) as { error?: string };
    return data.error ?? "Xatolik yuz berdi";
  } catch {
    return "Natija tasdiqlanmadi. Dastlabki ma’lumotlar bilan qayta urining.";
  }
}

export function AdminPage() {
  const [version, setVersion] = useState(0);
  const [message, formAction, pending] = useActionState(
    async (previous: string, formData: FormData) => {
      const result = await createTeacher(previous, formData);
      setVersion((v) => v + 1);
      return result;
    },
    "",
  );

  return (
    <div>
      <h1>Admin paneli</h1>

      <form action={formAction}>
        <h2>Yangi o'qituvchi</h2>
        <input name="name" maxLength={60} placeholder="Ism" required />
        <input name="email" type="email" placeholder="Email" required />
        <input
          name="password"
          type="password"
          placeholder="Parol (kamida 8 belgi)"
          minLength={8}
          autoComplete="new-password"
          required
        />
        <button disabled={pending}>
          {pending ? "Yaratilmoqda..." : "Yaratish"}
        </button>
      </form>

      {message && <p>{message}</p>}
      <UserList key={version} />
      <ChangePassword />
      <button onClick={() => signOut(auth)}>Chiqish</button>
    </div>
  );
}
