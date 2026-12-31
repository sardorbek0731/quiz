import type { StudentTest } from "./StudentTests";

export const resultConditions = {
  instant: "Urinishingiz baholangach natijani ko‘rasiz.",
  afterClose:
    "Umumiy kirish yopilib, urinishingiz baholangach natijani ko‘rasiz.",
  afterAll:
    "Umumiy kirish yopilib, barcha urinishlar baholangach natijani ko‘rasiz.",
  manual: "Natijani o‘qituvchi e’lon qilgach ko‘rasiz.",
};

const terms = [
  "groupId",
  "title",
  "testKind",
  "questionCount",
  "duration",
  "timingMode",
  "closesAt",
  "scorePolicy",
  "analysisMode",
  "permissionType",
  "permissionId",
  "expiresAt",
] as const;

export interface StartPreview
  extends Pick<StudentTest, (typeof terms)[number]> {
  testId: string;
  previousAttemptId?: string;
  startRevision: string;
  results: keyof typeof resultConditions;
  shuffleQuestions: boolean;
  shuffleOptions: boolean;
  entryRemainingMs: number;
  availableMs: number;
}

// Oyna ochiq paytda ro‘yxat yangilansa, faqat boshlash shartlarini solishtiramiz.
export function matchesPreview(
  test: StudentTest | undefined,
  preview: StartPreview,
) {
  return (
    test?.state === "open" &&
    test.id === preview.testId &&
    test.attemptId === preview.previousAttemptId &&
    terms.every((key) => test[key] === preview[key]) &&
    typeof preview.startRevision === "string" &&
    !!preview.startRevision &&
    Object.hasOwn(resultConditions, preview.results) &&
    typeof preview.shuffleQuestions === "boolean" &&
    typeof preview.shuffleOptions === "boolean" &&
    Number.isFinite(preview.entryRemainingMs) &&
    preview.entryRemainingMs > 0 &&
    Number.isFinite(preview.availableMs) &&
    preview.availableMs > 0
  );
}

export function previewTime(preview: StartPreview, elapsed: number) {
  const entry = Math.max(0, preview.entryRemainingMs - elapsed);
  const available =
    preview.timingMode === "full"
      ? preview.availableMs
      : Math.min(preview.availableMs, entry);
  return { entry, available };
}
