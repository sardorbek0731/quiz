import { hasVisibleText } from "../src/shared/identity.ts";
import type { TimingMode } from "./timing";
import type { ScorePolicy } from "./grades";
import type { AnalysisMode } from "./analysisPolicy";
import type { TestKind } from "./questionUsage";

export const isId = (id: string) => /^[0-9a-f-]{36}$/.test(id);

// Date.parse ayrim xato sanalarni (masalan, 30-fevralni) keyingi oyga o'tkazadi.
export function validTime(value: string) {
  const pattern =
    /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
  if (!pattern.test(value) || !Number.isFinite(Date.parse(value))) return false;
  const date = value.slice(0, 10);
  return (
    new Date(date).toISOString().startsWith(date) && !date.startsWith("0000")
  );
}

export interface Draft {
  title: string;
  groupId: string;
  duration: number | null;
  opensAt: string;
  closesAt: string;
  timingMode: TimingMode;
  shuffleQuestions: boolean;
  shuffleOptions: boolean;
  results: string;
  scorePolicy: ScorePolicy;
  analysisMode: AnalysisMode;
  testKind: TestKind;
  questionIds: string[];
  questionVersions: Record<string, string>;
}

export function parseDraft(body: Record<string, unknown>): Draft | string {
  const title = typeof body.title === "string" ? body.title.trim() : "";
  const groupId = body.groupId ?? "";
  const duration = body.duration === "" ? null : (body.duration ?? null);
  const opensAt = body.opensAt ?? "";
  const closesAt = body.closesAt ?? "";
  const timingMode = body.timingMode ?? "fixed";
  const results = body.results ?? "afterAll";
  const testKind = body.testKind === undefined ? "control" : body.testKind;
  if (testKind !== "control" && testKind !== "practice")
    return "Test turini tanlang.";
  const analysisMode =
    body.analysisMode === undefined ? "closed" : body.analysisMode;
  const scorePolicy =
    body.scorePolicy === undefined ? "best" : body.scorePolicy;
  const questionIds = body.questionIds ?? [];

  if (!hasVisibleText(title) || title.length > 100)
    return "Test nomiga ko‘rinadigan matn kiriting (100 belgigacha).";
  if (typeof groupId !== "string" || (groupId && !isId(groupId))) {
    return "Guruhni tekshiring";
  }
  if (
    duration !== null &&
    (typeof duration !== "number" ||
      !Number.isInteger(duration) ||
      duration < 1 ||
      duration > 300)
  ) {
    return "Davomiylik 1-300 daqiqa bo'lsin";
  }
  if (typeof opensAt !== "string" || (opensAt && !validTime(opensAt))) {
    return "Ochilish vaqti noto'g'ri";
  }
  if (typeof closesAt !== "string" || (closesAt && !validTime(closesAt))) {
    return "Yopilish vaqti noto'g'ri";
  }
  if (opensAt && closesAt && Date.parse(closesAt) <= Date.parse(opensAt)) {
    return "Yopilish vaqti ochilish vaqtidan keyin bo'lsin";
  }
  if (timingMode !== "fixed" && timingMode !== "full") {
    return "Vaqt rejimini tekshiring";
  }
  if (scorePolicy !== "best" && scorePolicy !== "latest") {
    return "Yakuniy ballni hisoblash tartibini tanlang.";
  }
  if (
    analysisMode !== "closed" &&
    analysisMode !== "mistakes" &&
    analysisMode !== "full"
  )
    return "Javoblar tahlili rejimini tanlang.";
  if (
    typeof results !== "string" ||
    !["instant", "afterClose", "afterAll", "manual"].includes(results)
  ) {
    return "Natija ko'rsatish turini tanlang";
  }
  const shuffleQuestions = body.shuffleQuestions ?? body.shuffle ?? true;
  const shuffleOptions = body.shuffleOptions ?? body.shuffle ?? true;
  if (
    typeof shuffleQuestions !== "boolean" ||
    typeof shuffleOptions !== "boolean"
  ) {
    return "Aralashtirish sozlamasini tekshiring";
  }
  if (
    !Array.isArray(questionIds) ||
    questionIds.length > 100 ||
    !questionIds.every((id) => typeof id === "string" && isId(id))
  ) {
    return "Bankdan ko'pi bilan 100 ta savol tanlang";
  }
  if (new Set(questionIds).size !== questionIds.length)
    return "Bitta savol bir necha marta tanlangan. Tanlovni tekshiring.";
  const versions = body.questionVersions ?? {};
  if (typeof versions !== "object" || Array.isArray(versions)) {
    return "Savollar versiyasini tekshiring";
  }
  const questionVersions: Record<string, string> = {};
  for (const id of questionIds) {
    const version = (versions as Record<string, unknown>)[id];
    if (version === undefined) continue;
    if (typeof version !== "string" || !version || version.length > 100) {
      return "Savol versiyasini tekshiring";
    }
    questionVersions[id] = version;
  }
  return {
    title,
    groupId,
    duration,
    opensAt: opensAt && new Date(opensAt).toISOString(),
    closesAt: closesAt && new Date(closesAt).toISOString(),
    timingMode,
    shuffleQuestions,
    shuffleOptions,
    results,
    analysisMode,
    testKind,
    scorePolicy,
    questionIds,
    questionVersions,
  };
}

export function draftDifferences(stored: Draft, submitted: Draft) {
  const labels: Record<keyof Draft, string> = {
    title: "test nomi",
    groupId: "guruh",
    duration: "davomiylik",
    opensAt: "ochilish vaqti",
    closesAt: "yopilish vaqti",
    timingMode: "vaqt rejimi",
    shuffleQuestions: "savollarni aralashtirish",
    shuffleOptions: "variantlarni aralashtirish",
    results: "natija ko‘rinishi",
    analysisMode: "tahlil rejimi",
    testKind: "test turi",
    scorePolicy: "yakuniy ball tartibi",
    questionIds: "savollar yoki ularning tartibi",
    questionVersions: "savollarning tasdiqlangan versiyalari",
  };
  // Firestore sanalarni boshqa aniqlikda qaytarishi mumkin.
  const current = parseDraft({ ...stored });
  if (typeof current === "string") return ["qoralama ma’lumotlari"];
  return (Object.keys(labels) as (keyof Draft)[])
    .filter((key) => {
      if (key === "questionIds")
        return (
          current.questionIds.length !== submitted.questionIds.length ||
          current.questionIds.some((id, i) => id !== submitted.questionIds[i])
        );
      if (key === "questionVersions")
        return current.questionIds.some(
          (id) =>
            submitted.questionIds.includes(id) &&
            current.questionVersions[id] !== submitted.questionVersions[id],
        );
      return current[key] !== submitted[key];
    })
    .map((key) => labels[key]);
}

export function publishError(draft: Draft) {
  const missing = [];
  if (!draft.groupId) missing.push("guruh");
  if (!draft.duration) missing.push("davomiylik");
  if (!draft.opensAt) missing.push("ochilish vaqti");
  if (!draft.closesAt) missing.push("yopilish vaqti");
  if (!draft.questionIds.length) missing.push("kamida bitta savol");
  if (missing.length)
    return "E'lon qilish uchun yetishmayapti: " + missing.join(", ");
  if (Date.parse(draft.closesAt) <= Date.now()) {
    return "Yopilish vaqti o'tib ketgan. Qoralamadagi vaqtni yangilang.";
  }
  if (
    draft.timingMode === "fixed" &&
    Date.parse(draft.closesAt) - Date.parse(draft.opensAt) <
      draft.duration! * 60_000
  ) {
    return "Qat'iy rejimda test ochiq turadigan vaqt davomiylikdan qisqa. Jadvalni uzaytiring yoki to'liq vaqtni tanlang.";
  }
}
