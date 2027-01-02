// Bank va yangi nashrda "one" rad etiladi. Eski testda haqiqiy
// xatoni tuzatish uchun o‘qituvchi uni alohida tasdiqlashi mumkin.
export function keyPolicy(
  type: "single" | "multiple",
  count: number,
  size: number,
) {
  if (count < 1 || count > size || (type === "single" && count !== 1))
    return "invalid";
  if (type === "multiple" && count === 1) return "one";
  if (count === size) return "all";
  return "normal";
}

export const multipleHint =
  "Kamida ikkita to‘g‘ri javobni belgilang yoki bitta javobli savol turini tanlang.";
