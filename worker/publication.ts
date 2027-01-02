import { keyPolicy, multipleHint } from "../src/shared/keyPolicy.ts";
import type { Draft } from "./draft";
import { gradingQuestion } from "./evaluation";
import type { GradeDoc, GradeValue } from "./grades";
import { questionContentError, questionVersion } from "./questions";
import { questionPrint, questionText } from "./questionUsage";

// Tekshirilgan savollar va kalitlar aynan shu ko‘rinishda nashr qilinadi.
export async function publicationContent(
  draft: Draft,
  teacherId: string,
  root: string,
  docs: ReadonlyMap<string, GradeDoc>,
) {
  const questions: GradeValue[] = [];
  const allCorrect: number[] = [];
  const answers: Record<string, GradeValue> = {};
  const prints: Record<string, GradeValue> = {};
  const seen = new Map<string, { numbers: number[]; answer: string }>();

  for (const [index, id] of draft.questionIds.entries()) {
    const number = index + 1;
    const question = docs.get(`${root}/questions/${id}`);
    const key = docs.get(`${root}/answerKeys/${id}`);
    if (
      question?.fields.teacherId?.stringValue !== teacherId ||
      key?.fields.teacherId?.stringValue !== teacherId
    )
      return `${number}-savol yoki kalit topilmadi. Qoralamani tahrirlang.`;
    if (draft.questionVersions[id] !== questionVersion(question, key))
      return `${number}-savolni tahrirlash oynasida tekshirib tasdiqlang.`;

    const { topic, text, type, options } = question.fields;
    const fields = { id: { stringValue: id }, topic, text, type, options };
    const checked = gradingQuestion(fields, key.fields.correct);
    if (!checked)
      return `${number}-savolning turi, variantlari yoki javob kaliti yaroqsiz. Savollar bankini tekshiring.`;
    const policy = keyPolicy(
      checked.type,
      checked.correct.length,
      checked.options.size,
    );
    if (policy === "one") return `${number}-savol. ${multipleHint}`;
    if (policy === "all") allCorrect.push(number);
    const invalid = questionContentError(
      checked.text,
      [...checked.options.values()],
      topic?.stringValue ?? "",
    );
    if (invalid) return `${number}-savol. ${invalid}`;
    const print = await questionPrint(fields);
    if (!print) return `${number}-savol matni va variantlarini tekshiring.`;

    // Variant harflari almashishi mumkin. To‘g‘ri javoblarni matniga
    // ko‘ra solishtiramiz, bir nechta javobning tartibi ahamiyatsiz.
    const answer = JSON.stringify(
      checked.correct.map((id) => questionText(checked.options.get(id))).sort(),
    );
    const match = seen.get(print);
    if (match) {
      if (match.answer !== answer)
        return `${match.numbers[0]}- va ${number}-savollar bir xil, lekin to‘g‘ri javoblari farq qiladi. Kalitlarni tekshiring.`;
      match.numbers.push(number);
    } else seen.set(print, { numbers: [number], answer });

    prints[id] = { stringValue: print };
    questions.push({ mapValue: { fields } });
    answers[id] = key.fields.correct;
  }
  const duplicates = [...seen.values()]
    .filter((group) => group.numbers.length > 1)
    .map((group) => group.numbers);
  return { questions, answers, prints, duplicates, allCorrect };
}
