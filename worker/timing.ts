export type TimingMode = "fixed" | "full";

type Fields = Record<
  string,
  {
    stringValue?: string;
    timestampValue?: string;
    integerValue?: string;
  }
>;

export function timingMode(test: Fields): TimingMode {
  return test.timingMode?.stringValue === "full" ? "full" : "fixed";
}

// Yopilgan testni qayta ochish tugagan urinishga vaqt qo'shmaydi.
function cutoff(test: Fields, start: number) {
  const lastClose = Date.parse(test.closedThrough?.timestampValue ?? "");
  return start < lastClose
    ? lastClose
    : Date.parse(test.closesAt.timestampValue!);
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

// Internet kechikishi uchun shaxsiy muddatdan keyin 5 soniya zaxira bor.
// Guruhning qat'iy yopilish chegarasi bu zaxirani ham to'xtatadi.
export function gradingTime(test: Fields, attempt: Fields) {
  const afterGrace = attemptDeadline(test, attempt) + 5001;
  if (attempt.timingMode?.stringValue !== "fixed") return afterGrace;
  const close = cutoff(
    test,
    Date.parse(attempt.startedAt?.timestampValue ?? ""),
  );
  const extra = attempt.extraUntil?.timestampValue;
  return extra && Date.parse(extra) > close
    ? afterGrace
    : Math.min(afterGrace, close);
}

export function answersClosed(test: Fields, attempt: Fields, now: number) {
  return now >= gradingTime(test, attempt);
}

export function nextGradeAt(test: Fields, attempt: Fields) {
  return { timestampValue: new Date(gradingTime(test, attempt)).toISOString() };
}
