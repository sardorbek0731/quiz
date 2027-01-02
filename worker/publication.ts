import { keyPolicy, multipleHint } from "../src/shared/keyPolicy.ts";
import type { Draft } from "./draft";
import { gradingQuestion } from "./evaluation";
import type { GradeDoc, GradeValue } from "./grades";
import { questionContentError, questionVersion } from "./questions";
import { questionPrint } from "./questionUsage";
import { copyGroups, type CopyInput } from "../src/shared/questionCopies.ts";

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
  const compared: CopyInput[] = [];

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

    compared.push({
      number,
      text: checked.text,
      options: [...checked.options.values()],
      answers: checked.correct.map((id) => checked.options.get(id)!),
    });
    prints[id] = { stringValue: print };
    questions.push({ mapValue: { fields } });
    answers[id] = key.fields.correct;
  }
  const { duplicates, conflicts, similar } = copyGroups(compared);
  if (conflicts.length) {
    const numbers = conflicts[0];
    return (
      numbers.join("- va ") +
      "-savollar bir xil, lekin to‘g‘ri javoblari farq qiladi. Kalitlarni tekshiring."
    );
  }
  return { questions, answers, prints, duplicates, similar, allCorrect };
}
