import { useState, type SubmitEvent } from "react";
import {
  EmailAuthProvider,
  reauthenticateWithCredential,
  updatePassword,
} from "firebase/auth";
import { auth } from "../../shared/firebase";

export function ChangePassword() {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const current = String(data.get("current"));
    const next = String(data.get("next"));

    if (next !== String(data.get("repeat"))) {
      return setMessage("Yangi parollar bir xil emas");
    }

    const user = auth.currentUser;
    if (!user?.email) return;

    setBusy(true);
    setMessage("");
    try {
      // Avval hozirgi parol tekshiriladi
      await reauthenticateWithCredential(
        user,
        EmailAuthProvider.credential(user.email, current),
      );
      await updatePassword(user, next);
      form.reset();
      setMessage("Parol o'zgartirildi ✅");
    } catch {
      setMessage(
        "O'zgartirib bo'lmadi. Hozirgi parol va internetni tekshiring.",
      );
    }
    setBusy(false);
  }

  if (!open)
    return <button onClick={() => setOpen(true)}>Parolni o'zgartirish</button>;

  return (
    <form onSubmit={submit}>
      <input
        name="current"
        type="password"
        placeholder="Hozirgi parol"
        autoComplete="current-password"
        required
      />
      <input
        name="next"
        type="password"
        placeholder="Yangi parol (kamida 8 belgi)"
        minLength={8}
        autoComplete="new-password"
        required
      />
      <input
        name="repeat"
        type="password"
        placeholder="Yangi parolni takrorlang"
        minLength={8}
        autoComplete="new-password"
        required
      />
      <button disabled={busy}>{busy ? "Kutilmoqda..." : "Saqlash"}</button>
      <button
        type="button"
        onClick={() => {
          setOpen(false);
          setMessage("");
        }}
      >
        Yopish
      </button>
      {message && <p>{message}</p>}
    </form>
  );
}
