import { api } from "../../shared/api";
import { changePassword, withPasswordLock } from "./passwordChange";
import { useRef, useState, type SubmitEvent } from "react";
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

  const submitting = useRef(false);

  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current) return;
    const form = event.currentTarget;
    const user = auth.currentUser;
    const email = user?.email;
    if (!user || !email) return setMessage("Tizimga qayta kiring.");
    if (!navigator.onLine)
      return setMessage("Internetga ulanib qayta urining.");
    const data = new FormData(form);
    submitting.current = true;
    setBusy(true);
    setMessage("");
    let started = false;
    const run = () =>
      changePassword(data, {
        current: () =>
          auth.currentUser === user &&
          user.email === email &&
          (started || form.isConnected),
        verify: (password) =>
          reauthenticateWithCredential(
            user,
            EmailAuthProvider.credential(email, password),
          ),
        save: (password) => {
          started = true;
          return updatePassword(user, password);
        },
        sync: async () =>
          (
            await api("/api/session", {
              method: "POST",
              signal: AbortSignal.timeout(12000),
            })
          ).status === 204,
      });
    try {
      const result = await withPasswordLock(user.uid, run, navigator.locks);
      if (auth.currentUser === user && form.isConnected) setMessage(result);
    } catch {
      if (auth.currentUser === user && form.isConnected)
        setMessage(
          started
            ? "Natija tasdiqlanmadi. Yangi parol bilan kirishni tekshiring."
            : "Amal boshlanmadi. Sahifani yangilab qayta urining.",
        );
    } finally {
      form.reset();
      submitting.current = false;
      setBusy(false);
    }
  }

  if (!open)
    return <button onClick={() => setOpen(true)}>Parolni o'zgartirish</button>;

  return (
    <form onSubmit={submit}>
      <p>Parol yangilangach, boshqa qurilmalarda qayta kirish kerak bo‘ladi.</p>
      <fieldset disabled={busy}>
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
        <button type="submit">{busy ? "Kutilmoqda..." : "Saqlash"}</button>
        <button
          type="button"
          onClick={() => {
            setOpen(false);
            setMessage("");
          }}
        >
          Yopish
        </button>
      </fieldset>
      {message && <p role="status">{message}</p>}
    </form>
  );
}
