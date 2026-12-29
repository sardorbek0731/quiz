import { analysisModeOf, availableAnalysis } from "./analysisPolicy";
import { attemptIdOf } from "./attemptId";
import { gradeDetails, type Scores } from "./finalScore";
import { attemptNumberOf, scorePolicyOf, type GradeFields } from "./grades";
import type { Waiting } from "./resultRelease";

// Topshirish, natijani yangilash va tarixni ochishda bir xil ochiq maydonlar.
export function studentResult(
  testId: string,
  test: GradeFields,
  submitted: GradeFields,
  scores: Scores,
  waitingFor: Waiting,
) {
  return {
    finished: true,
    testId,
    attemptId: attemptIdOf(submitted),
    attemptNumber: attemptNumberOf(submitted),
    title: test.title.stringValue,
    total: Number(submitted.total.integerValue),
    scorePolicy: scorePolicyOf(test),
    analysisMode: analysisModeOf(test),
    ...scores,
    ...(waitingFor
      ? {
          score: null,
          waitingFor,
          ...(waitingFor === "close" && {
            closesAt: test.closesAt.timestampValue,
          }),
        }
      : { ...gradeDetails(submitted), analysis: availableAnalysis(test) }),
  };
}
