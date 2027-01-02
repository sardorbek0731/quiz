import { keyPolicy } from "../src/shared/keyPolicy.ts";
import {
  keyMatches,
  list,
  validGrade,
  type GradeFields as Fields,
  type GradeValue as Value,
} from "./grades";

type Question = {
  text: string;
  type: "single" | "multiple";
  options: Map<string, string>;
  correct: string[];
};
export type GradingKey = ReadonlyMap<string, Question>;

function ids(value?: Value) {
  if (!value?.arrayValue) return;
  const items = list(value);
  if (!Array.isArray(items)) return;
  const result = new Set<string>();
  for (const item of items) {
    const id = item?.stringValue;
    if (!id || result.has(id)) return;
    result.add(id);
  }
  return [...result];
}

// E’lon qilishda ham, urinishni baholashda ham bir xil kalit talab qilinadi.
export function gradingQuestion(q: Fields, key?: Value): Question | undefined {
  const type = q.type?.stringValue;
  const text = q.text?.stringValue;
  if (!text || (type !== "single" && type !== "multiple")) return;
  const options = new Map<string, string>();
  const values = list(q.options);
  if (!Array.isArray(values) || values.length < 2 || values.length > 6) return;
  for (const option of values) {
    const fields = option?.mapValue?.fields;
    const value = fields?.id?.stringValue;
    const label = fields?.text?.stringValue;
    if (!value || !label || options.has(value)) return;
    options.set(value, label);
  }
  const correct = ids(key);
  if (
    !correct?.length ||
    keyPolicy(type, correct.length, options.size) === "invalid" ||
    correct.some((value) => !options.has(value))
  )
    return;
  return { text, type, options, correct };
}

// Savollar banki keyin o‘zgarishi mumkin. Eski urinishlar uchun ham savol
// turi va variantlarni faqat nashr qilingan nusxadan olamiz.
export function gradingKey(
  test: Fields,
  key: Fields | undefined,
  content: Fields | undefined,
): GradingKey | undefined {
  const keys = key?.answers?.mapValue?.fields;
  const questions = list(content?.questions);
  if (
    !key ||
    !keyMatches(test, key) ||
    !keys ||
    !Array.isArray(questions) ||
    !questions.length
  )
    return;
  const expected =
    test.questionIds === undefined ? Object.keys(keys) : ids(test.questionIds);
  if (
    expected?.length !== questions.length ||
    Object.keys(keys).length !== questions.length
  )
    return;
  const remaining = new Set(expected);
  const result = new Map<string, Question>();
  for (const item of questions) {
    const q = item?.mapValue?.fields;
    const id = q?.id?.stringValue;
    if (!q || !id || !remaining.delete(id)) return;
    const question = gradingQuestion(q, keys[id]);
    if (!question) return;
    result.set(id, question);
  }
  return result;
}

// Bo‘sh tanlov va javob berilmagan savol — 0 ball. Avval saqlangan
// javobning faqat versiyasi qolgan bo‘lsa, uni bo‘sh deb hisoblamaymiz.
export function evaluateAnswers(sheet: Fields, key: GradingKey) {
  const order = list(sheet.order);
  const answers = sheet.answers?.mapValue;
  if (!answers || !Array.isArray(order) || order.length !== key.size) return;
  const fields = answers.fields ?? {};
  if (Object.keys(fields).some((id) => !key.has(id))) return;
  const revisions = sheet.answerRevisions?.mapValue;
  if (sheet.answerRevisions && !revisions) return;
  for (const [id, revision] of Object.entries(revisions?.fields ?? {}))
    if (!revision?.stringValue || !Object.hasOwn(fields, id)) return;

  const seen = new Set<string>();
  const rows = [];
  let score = 0;
  for (const item of order) {
    const saved = item?.mapValue?.fields;
    const id = saved?.id?.stringValue;
    if (!id || seen.has(id)) return;
    seen.add(id);
    const question = key.get(id);
    if (!question || (saved.type && saved.type.stringValue !== question.type))
      return;
    const { options, correct, type } = question;
    const choices = ids(saved.options);
    const chosen = Object.hasOwn(fields, id) ? ids(fields[id]) : [];
    if (
      choices?.length !== options.size ||
      choices.some((v) => !options.has(v)) ||
      !chosen ||
      (type === "single" && chosen.length > 1) ||
      chosen.some((v) => !options.has(v))
    )
      return;
    const match =
      correct.length === chosen.length &&
      correct.every((v) => chosen.includes(v));
    if (match) score++;
    rows.push({
      id,
      choices,
      chosen,
      question,
      state: !chosen.length ? "blank" : match ? "correct" : "wrong",
    });
  }
  return { score, total: rows.length, rows };
}

export function verifiedAnswers(test: Fields, key: GradingKey, sheet: Fields) {
  if (!validGrade(test, sheet)) return;
  const result = evaluateAnswers(sheet, key);
  if (
    result &&
    result.score === Number(sheet.score.integerValue) &&
    result.total === Number(sheet.total.integerValue)
  )
    return result.rows;
}
