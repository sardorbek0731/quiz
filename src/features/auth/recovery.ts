import { signInAddress, normalizeIdentity } from "../../shared/identity.ts";

export async function recoverPassword(
  form: FormData,
  verify: (code: string) => Promise<string>,
  confirm: (code: string, password: string) => Promise<void>,
) {
  const email = signInAddress(String(form.get("login") ?? ""));
  const code = String(form.get("code") ?? "").trim();
  const password = String(form.get("password") ?? "");
  if (!email || !code) return "Login yoki email va tiklash kodini kiriting.";
  if (password.length < 8)
    return "Yangi parol kamida 8 belgidan iborat bo‘lsin.";
  if (password !== form.get("repeat")) return "Yangi parollar bir xil emas.";
  let submitting = false;
  try {
    const owner = await verify(code);
    if (normalizeIdentity(owner) !== email)
      return "Kod bu akkauntga tegishli emas.";
    submitting = true;
    await confirm(code, password);
    return "Parol yangilandi. Yangi parol bilan tizimga kiring.";
  } catch (error) {
    switch ((error as { code?: string })?.code) {
      case "auth/invalid-action-code":
      case "auth/expired-action-code":
        return "Kod yaroqsiz, ishlatilgan yoki muddati tugagan. Administratordan yangi kod so‘rang.";
      case "auth/weak-password":
      case "auth/password-does-not-meet-requirements":
        return "Kuchliroq parol tanlang.";
      case "auth/user-disabled":
        return "Akkaunt bloklangan. Administratorga murojaat qiling.";
      case "auth/too-many-requests":
        return "Urinishlar ko‘p. Biroz kutib qayta urining.";
      default:
        return submitting
          ? "Natija tasdiqlanmadi. Avval yangi parol bilan kirib ko‘ring."
          : "Kodni tekshirib bo‘lmadi. Keyinroq qayta urining.";
    }
  }
}
