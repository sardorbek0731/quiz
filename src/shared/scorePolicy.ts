export const scoreLabels = {
  best: "Eng yuqori natija",
  latest: "Oxirgi natija",
};

export type ScorePolicy = keyof typeof scoreLabels;

export interface PublishedGrade {
  attemptId: string;
  score: number;
  total: number;
  keyVersion: number;
  correction?: {
    before: number;
    after: number;
    version: number;
    reason: string;
  };
}
