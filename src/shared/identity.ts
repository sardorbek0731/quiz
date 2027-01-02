const studentDomain = "@student.quiz.local";

// Check for a visible base without removing joiners, accents or direction
// marks from real names. U+2800 (Braille blank) is a symbol, not a space.
export function hasVisibleText(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /[^\s\p{Default_Ignorable_Code_Point}\p{Cc}\p{Cf}\p{Cs}\p{M}\u2800]/u.test(
      value,
    )
  );
}

export const normalizeIdentity = (value: string) => value.trim().toLowerCase();
export const validLogin = (value: string) => /^[a-z0-9._]{4,30}$/.test(value);
export const studentEmail = (login: string) =>
  normalizeIdentity(login) + studentDomain;

export function validTeacherEmail(email: string) {
  const value = normalizeIdentity(email);
  return (
    value.length <= 254 &&
    !value.endsWith(studentDomain) &&
    /^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/.test(value)
  );
}

export function signInAddress(input: string) {
  const value = normalizeIdentity(input);
  // Allow existing Firebase emails even when new registrations are stricter.
  if (value.includes("@")) return value;
  return validLogin(value) ? studentEmail(value) : null;
}

export function loginError(error: unknown) {
  switch ((error as { code?: string } | null)?.code) {
    case "auth/network-request-failed":
    case "auth/internal-error":
      return "Ulanish uzildi. Internetni tekshirib, qayta urining.";
    case "auth/too-many-requests":
      return "Urinishlar ko‘p. Biroz kutib, qayta urining.";
    case "auth/user-disabled":
      return "Akkaunt bloklangan. Administratorga murojaat qiling.";
    case "auth/invalid-email":
    case "auth/invalid-credential":
    case "auth/user-not-found":
    case "auth/wrong-password":
      return "Login, email yoki parol noto‘g‘ri.";
    default:
      return "Kirish tasdiqlanmadi. Keyinroq qayta urining.";
  }
}
