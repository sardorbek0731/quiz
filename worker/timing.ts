import type { GradeFields as Fields, GradeValue } from "./grades";

export type TimingMode = "fixed" | "full";

export function timingMode(test: Fields): TimingMode {
  return test.timingMode?.stringValue === "full" ? "full" : "fixed";
}

// Umumiy kirish oralig‘i. Shaxsiy ruxsat va boshlangan urinishning
// muddati alohida tekshiriladi.
export function entryWindow(test: Fields, now: number) {
  const opens = Date.parse(test.opensAt?.timestampValue ?? "");
  const closes = Date.parse(test.closesAt?.timestampValue ?? "");
  if (![opens, closes, now].every(Number.isFinite)) return "invalid";
  // Eski versiyada hali boshlanmagan testni ham yopish mumkin edi.
  if (closes <= opens) return "unopened";
  if (now < opens) return "scheduled";
  return now < closes ? "open" : "closed";
}

// Qayta ochilganda hali baholanmagan urinishlar ham o'z muddatini saqlaydi.
// Kech saqlangan jadvalni o'qishda va mustahkamlashda bir xil chegara keladi.
export function reopeningFields(
  test: Fields,
  closedThrough: GradeValue,
): Fields {
  const previous = test.closedThrough;
  if (!previous || timingMode(test) === "full") return { closedThrough };
  const earlier = test.earlierClosings?.arrayValue?.values ?? [];
  const values =
    Date.parse(previous.timestampValue!) <
    Date.parse(closedThrough.timestampValue!)
      ? [...earlier, previous]
      : earlier;
  return {
    closedThrough,
    ...(values.length && { earlierClosings: { arrayValue: { values } } }),
  };
}

// Urinishga boshlanganidan keyingi birinchi yopilish tegishli.
function cutoff(test: Fields, start: number) {
  const lastClose = Date.parse(test.closedThrough?.timestampValue ?? "");
  if (start < lastClose) {
    for (const close of test.earlierClosings?.arrayValue?.values ?? []) {
      const time = Date.parse(close.timestampValue!);
      if (start < time) return time;
    }
    return lastClose;
  }
  return Date.parse(test.closesAt.timestampValue!);
}

export function initialDeadline(test: Fields, mode: TimingMode, start: number) {
  const end = start + Number(test.duration.integerValue) * 60_000;
  return mode === "full" ? end : Math.min(end, cutoff(test, start));
}

// Eski urinishda qo'shimcha vaqt yoki qayta ishlash huquqi bo'lishi mumkin.
// Uni va to'liq vaqtli urinishni saqlangan muddat bo'yicha davom ettiramiz.
export function attemptDeadline(test: Fields, attempt: Fields) {
  if (attempt.timingMode?.stringValue !== "fixed") {
    return Date.parse(attempt.deadline?.timestampValue ?? "");
  }

  const start = Date.parse(attempt.startedAt?.timestampValue ?? "");
  const regular = initialDeadline(test, "fixed", start);
  const extra = attempt.extraUntil?.timestampValue;
  return extra ? Math.max(regular, Date.parse(extra)) : regular;
}

// Qat’iy yopilishdan keyin faqat oldin tekshirilgan javoblarning
// saqlanishini kutamiz. Yangi javob qabul qilish vaqti uzaymaydi.
export const fixedGradingTime = (close: number) => close + 5000;

function submissionTimes(test: Fields, attempt: Fields) {
  // Shaxsiy muddatdan 5 soniya o‘tgan paytda ham javob qabul qilinadi.
  const deadline = attemptDeadline(test, attempt);
  const afterGrace = deadline + 5001;
  if (attempt.timingMode?.stringValue === "fixed") {
    const close = cutoff(
      test,
      Date.parse(attempt.startedAt?.timestampValue ?? ""),
    );
    // Alohida berilgan vaqt yopilishdan keyin tugasa, shaxsiy muddat amal qiladi.
    if (deadline <= close && close <= afterGrace)
      return { close, grade: fixedGradingTime(close) };
  }
  return { close: afterGrace, grade: afterGrace };
}

export function answersClosed(test: Fields, attempt: Fields, now: number) {
  return now >= submissionTimes(test, attempt).close;
}

export function gradingTime(test: Fields, attempt: Fields) {
  return submissionTimes(test, attempt).grade;
}

export function gradingDue(test: Fields, attempt: Fields, now: number) {
  return now >= gradingTime(test, attempt);
}

// O‘quvchi uchun taymer tugagan, ammo oxirgi yozuvlarni hali kutyapmiz.
export function finalizing(test: Fields, attempt: Fields, now: number) {
  return (
    attempt.status?.stringValue === "active" &&
    now >= attemptDeadline(test, attempt) &&
    !gradingDue(test, attempt, now)
  );
}

export function nextGradeAt(test: Fields, attempt: Fields) {
  return { timestampValue: new Date(gradingTime(test, attempt)).toISOString() };
}
