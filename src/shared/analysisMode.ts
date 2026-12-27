export const analysisLabels = {
  closed: "Yopiq",
  mistakes: "Xatolarni ko‘rsatish",
  full: "To‘liq tahlil",
};
export type AnalysisMode = keyof typeof analysisLabels;
export interface AvailableAnalysis {
  mode: Exclude<AnalysisMode, "closed">;
  version: number;
}
