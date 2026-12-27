export type GradeValue = {
  stringValue?: string;
  integerValue?: string;
  booleanValue?: boolean;
  timestampValue?: string;
  arrayValue?: { values?: GradeValue[] };
  mapValue?: { fields?: GradeFields };
};
export type GradeFields = Record<string, GradeValue>;
export type ScorePolicy = "best" | "latest";
export const historyPageSize = 10;
export const historyPageOf = (number: number, size: number) =>
  Math.floor((number - 1) / size);

// Sozlamasiz eski testlarda avvalgi tartib saqlanadi.
export const scorePolicyOf = (test: GradeFields): ScorePolicy =>
  test.scorePolicy?.stringValue === "best" ? "best" : "latest";

export const historyGradeFields = [
  "testId",
  "studentId",
  "attemptId",
  "startedAt",
  "status",
  "releasedAtArchive",
  "previousReleasedId",
  "score",
  "total",
  "keyVersion",
  "stagedGrade",
  "correction",
];
export type GradeDoc = {
  name: string;
  updateTime: string;
  fields: GradeFields;
};
export const list = (value?: GradeValue) => value?.arrayValue?.values ?? [];
export const versionOf = (fields: GradeFields) =>
  fields.keyVersion === undefined ? 1 : Number(fields.keyVersion.integerValue);

// E’lon, tarix va o‘qituvchi ro‘yxati bir xil mezon bilan tekshiriladi.
export function hasGrade(fields: GradeFields) {
  const score = Number(fields.score?.integerValue);
  const total = Number(fields.total?.integerValue);
  return (
    fields.status?.stringValue === "submitted" &&
    !!fields.score?.integerValue &&
    Number.isSafeInteger(score) &&
    Number.isSafeInteger(total) &&
    total > 0 &&
    score >= 0 &&
    score <= total
  );
}

export function gradeRequirements(test: GradeFields) {
  const total = test.questionIds ? list(test.questionIds).length : undefined;
  return { version: versionOf(test), total };
}

// Avval currentGrade orqali faollashgan baho olinadi. Eski testlarda
// savollar ro‘yxati yoki 1-versiya belgisi bo‘lmasligi mumkin.
export function validGrade(test: GradeFields, grade: GradeFields) {
  const { version, total } = gradeRequirements(test);
  return (
    hasGrade(grade) &&
    Number.isSafeInteger(version) &&
    version > 0 &&
    versionOf(grade) === version &&
    (total === undefined || Number(grade.total.integerValue) === total)
  );
}

export function keyMatches(test: GradeFields, key: GradeFields) {
  return (
    versionOf(key) === versionOf(test) &&
    key.gradeSet?.stringValue === test.gradeSet?.stringValue
  );
}

export function gradingKeys(test: GradeFields, key?: GradeFields) {
  if (!key || !keyMatches(test, key)) return;
  return key.answers?.mapValue?.fields;
}

// Joriy va tarixdagi baholar faqat test bilan birga faollashgan to'plamdan olinadi.
// Keyingi hisoblash boshlanganda amaldagi baho asosiy maydonlarga ko'chiriladi.
export function currentGrade(
  test: GradeFields,
  fields: GradeFields,
): GradeFields {
  const next = fields.stagedGrade?.mapValue?.fields;
  if (
    !next ||
    !test.gradeSet?.stringValue ||
    next.gradeSet?.stringValue !== test.gradeSet.stringValue
  )
    return fields;
  return {
    ...fields,
    score: next.score,
    keyVersion: next.keyVersion,
    ...(next.correction && { correction: next.correction }),
  };
}

// Birinchi baho va qayta hisoblash uchun yagona qoida.
export function isCorrect(
  correct: (string | undefined)[],
  given: (string | undefined)[],
) {
  return (
    correct.length === given.length && correct.every((id) => given.includes(id))
  );
}

export function calculateScore(sheet: GradeFields, keys: GradeFields) {
  const questions = list(sheet.order);
  const answers = sheet.answers?.mapValue?.fields ?? {};
  if (!questions.length) return;
  let score = 0;
  const seen = new Set<string>();
  for (const item of questions) {
    const id = item.mapValue?.fields?.id?.stringValue;
    if (!id || seen.has(id)) return;
    seen.add(id);
    const correct = list(keys[id]).map((v) => v.stringValue);
    if (!correct.length || correct.some((c) => !c)) return;
    const given = list(answers[id]).map((v) => v.stringValue);
    if (isCorrect(correct, given)) score++;
  }
  return { score, total: questions.length };
}

// Yangi yoki tarixga ko'chgan urinish hatto so'rov sahifasidan tashqarida
// bo'lsa ham, eski ko'rib chiqish asosida natijalar almashtirilmaydi.
export function attemptChange(root: string, testId: string) {
  return {
    update: {
      name: root + "/attemptChanges/" + testId,
      fields: { revision: { stringValue: crypto.randomUUID() } },
    },
  };
}
