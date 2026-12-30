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

// Har bir amal testga bir marta yoziladi. Urinish faqat o‘zi
// boshlanganidan keyingi qarorlarni ko‘radi, hatto ayni millisekundda
// test yopilib, qayta ochilsa ham.
export function workClosures(test: Fields) {
  return test.workClosures?.arrayValue?.values ?? [];
}

export function personalTime(test: Fields, attempt: Fields) {
  if (attempt.permissionId || attempt.permissionType) return "permission";
  if (attempt.extraUntil || Number(attempt.timeRevision?.integerValue) > 0)
    return "extra";
  if (!attempt.timingMode) return "legacy";
  // Eski to‘liq vaqtli urinishlarda qo‘shilgan daqiqalar faqat
  // deadline ichida saqlangan. Qat’iy testda to‘liq vaqt alohida beriladi.
  if (attempt.timingMode.stringValue === "full") {
    if (timingMode(test) === "fixed") return "permission";
    const start = Date.parse(attempt.startedAt?.timestampValue ?? "");
    const end = Date.parse(attempt.deadline?.timestampValue ?? "");
    if (end > start + Number(test.duration.integerValue) * 60_000)
      return "extra";
    if (
      !attempt.attemptId ||
      attempt.attemptId.stringValue?.startsWith("legacy-")
    )
      return "legacy";
  }
}

// Ro‘yxat, hisobot va taymer bir xil shaxsiy vaqt maydonlarini oladi.
export const attemptTimingFields = [
  "startedAt",
  "timingMode",
  "deadline",
  "extraUntil",
  "timeRevision",
  "permissionId",
  "permissionType",
  "workIndex",
  "extraAfterStop",
];

function limits(test: Fields, attempt: Fields) {
  const fixed = attempt.timingMode?.stringValue === "fixed";
  const start = Date.parse(attempt.startedAt?.timestampValue ?? "");
  const decisions = workClosures(test);
  const index = Number(attempt.workIndex?.integerValue ?? 0);
  let close = fixed ? cutoff(test, start) : Infinity;
  // Faqat kirish yopilganda oldingi jadval boshlangan urinishga saqlanadi.
  // Oldinroq tabiiy yopilgan oynaga keyingi qaror ta’sir qilmaydi.
  const first = decisions[index]?.mapValue?.fields;
  if (
    fixed &&
    first?.scheduledUntil &&
    (!first.since || start >= Date.parse(first.since.timestampValue!))
  )
    close = Date.parse(first.scheduledUntil.timestampValue!);

  const extra = attempt.extraUntil?.timestampValue;
  const deadline = fixed
    ? Math.max(
        Math.min(start + Number(test.duration.integerValue) * 60_000, close),
        extra ? Date.parse(extra) : -Infinity,
      )
    : Date.parse(attempt.deadline?.timestampValue ?? "");
  // O‘qituvchi majburiy yakundan so‘ng yana vaqt bersa, faqat yangi
  // muddat amal qiladi. Avvalgi oddiy vaqt qayta tiklanmaydi.
  if (attempt.extraAfterStop?.booleanValue && extra)
    return { deadline: Date.parse(extra), close: Infinity, stopped: false };
  if (index < decisions.length && !personalTime(test, attempt)) {
    for (let i = index; i < decisions.length; i++) {
      const decision = decisions[i].mapValue!.fields!;
      if (!decision.finish?.booleanValue) continue;
      const at = Date.parse(decision.at.timestampValue!);
      if (at < deadline) return { deadline: at, close: at, stopped: true };
      break;
    }
  }
  return { deadline, close, stopped: false };
}

export function attemptDeadline(test: Fields, attempt: Fields) {
  return limits(test, attempt).deadline;
}

export function stoppedEarly(test: Fields, attempt: Fields) {
  return limits(test, attempt).stopped;
}

// Qat’iy yopilishdan keyin faqat oldin tekshirilgan javoblarning
// saqlanishini kutamiz. Yangi javob qabul qilish vaqti uzaymaydi.
export const fixedGradingTime = (close: number) => close + 5000;

function submissionTimes(test: Fields, attempt: Fields) {
  const { deadline, close } = limits(test, attempt);
  const afterGrace = deadline + 5001;
  if (deadline <= close && close <= afterGrace)
    return { close, grade: fixedGradingTime(close) };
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
