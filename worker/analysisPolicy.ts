import type { GradeFields as Fields } from "./grades";

export type AnalysisMode = "closed" | "mistakes" | "full";

export function analysisModeOf(test: Fields): AnalysisMode {
  const mode = test.analysisMode?.stringValue;
  return mode === "mistakes" || mode === "full" ? mode : "closed";
}

export const analysisLocked = (test: Fields) => !!test.analysisOpenedAt;
export const lockedMessage =
  "Javoblar tahlili ochilgan. Testni qayta ochish yoki yangi ruxsat berish mumkin emas.";

// Bu ma’lumot ham faqat e’lon qilingan urinishga qo‘shiladi.
export function availableAnalysis(test: Fields) {
  const mode = analysisModeOf(test);
  const version = Number(test.keyVersion?.integerValue);
  if (
    mode === "closed" ||
    test.status?.stringValue !== "published" ||
    !test.teacherId?.stringValue ||
    test.analysisOpenedBy?.stringValue !== test.teacherId.stringValue ||
    !Number.isSafeInteger(version) ||
    version < 1
  )
    return;
  const opened = Date.parse(test.analysisOpenedAt?.timestampValue ?? "");
  if (
    opened >= Date.parse(test.closesAt?.timestampValue ?? "") &&
    opened <= Date.now()
  )
    return { mode, version };
}
