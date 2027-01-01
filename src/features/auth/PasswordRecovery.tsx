import { useActionState, useState } from "react";
import { verifyPasswordResetCode, confirmPasswordReset } from "firebase/auth";
import { auth } from "../../shared/firebase";
import { recoverPassword } from "./recovery";

export function PasswordRecovery() {
  const [open, setOpen] = useState(false);
  const [message, action, pending] = useActionState(
    (_previous: string, form: FormData) =>
      recoverPassword(
        form,
        (code) => verifyPasswordResetCode(auth, code),
        (code, password) => confirmPasswordReset(auth, code, password),
      ),
    "",
  );
  return (
    <>
      <button
        disabled={pending}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        Parolni unutdingizmi?
      </button>
      {open && (
        <form action={action}>
          <p>
            Administratorga shaxsan murojaat qiling. O‘qituvchi ham siz uchun
            so‘rov yubora oladi. Bir martalik kodni hech kimga bermang.
          </p>
          <input
            name="login"
            placeholder="Email yoki login"
            autoComplete="username"
            required
          />
          <input
            name="code"
            type="password"
            placeholder="Tiklash kodi"
            autoComplete="one-time-code"
            required
          />
          <input
            name="password"
            type="password"
            placeholder="Yangi parol"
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
          <button disabled={pending}>
            {pending ? "Kutilmoqda..." : "Parolni yangilash"}
          </button>
          {message && <p role="status">{message}</p>}
        </form>
      )}
    </>
  );
}
