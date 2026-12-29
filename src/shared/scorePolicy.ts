import type { AnalysisMode, AvailableAnalysis } from "./analysisMode";

export const scoreLabels = {
  best: "Eng yuqori natija",
  latest: "Oxirgi natija",
};

export type ScorePolicy = keyof typeof scoreLabels;

export interface PublishedGrade {
  attemptId: string;
  attemptNumber?: number;
  score: number;
  total: number;
  keyVersion: number;
  correction?: {
    before: number;
    after: number;
    version: number;
  };
}

export interface StudentScores {
  attemptId: string;
  attemptNumber?: number;
  scorePolicy: ScorePolicy;
  finalResult: PublishedGrade | null;
  finalUnavailable?: boolean;
  previousResult?: PublishedGrade;
  adjustedResult?: PublishedGrade;
}

export interface Result extends StudentScores {
  unconfirmed?: number[];
  analysisMode: AnalysisMode;
  analysis?: AvailableAnalysis;
  finished: true;
  testId: string;
  title: string;
  total: number;
  score: number | null;
  keyVersion?: number;
  correction?: PublishedGrade["correction"];
  waitingFor?: "close" | "attempts" | "manual" | "retry";
  closesAt?: string;
}
