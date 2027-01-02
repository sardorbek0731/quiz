import {
  copyIdentity,
  answerIdentity,
  similarStem,
  printVersion,
} from "../src/shared/questionCopies.ts";
import type { Env } from "./auth";
import type { ServiceEnv } from "./google";
import {
  firestore,
  firestoreRows,
  orderedDocuments,
  queryRows,
  rootOf,
  type DocumentRow,
} from "./groups";
import { list, type GradeDoc } from "./grades";
import { digest } from "./questionUsage";
import { pageKey, signText } from "./pageToken";
import { isId } from "./draft";
import { gradingQuestion } from "./evaluation";

export type ExpectedQuestion = {
  topic: string;
  text: string;
  type: string;
  options: string[];
  correct: string[];
};
export const optionId = (index: number) => "abcdef"[index];

type Database = Env & ServiceEnv;
const text = (stringValue: string) => ({ stringValue });
const equal = (fieldPath: string, value: string) => ({
  fieldFilter: { field: { fieldPath }, op: "EQUAL", value: text(value) },
});

export async function bankKeys(
  owner: string,
  question: string,
  options: string[],
) {
  const [exact, stem] = await Promise.all(
    [copyIdentity(question, options), similarStem(question)].map((value) =>
      digest([printVersion, owner, value]),
    ),
  );
  return { copyExact: text(exact), copyStem: text(stem) };
}

// Look up a representative, not the whole bank. Exclude the edited record.
// Legacy questions are not rewritten just to index them (that would invalidate drafts).
export async function bankCopyReview(
  env: Database,
  owner: string,
  transaction: string,
  id: string,
  expected: ExpectedQuestion,
  keys: Awaited<ReturnType<typeof bankKeys>>,
  revision: string | null,
  hint: unknown,
  accepted: unknown,
) {
  const root = rootOf(env);
  const prefix = root + "/questions/";
  const exact = copyIdentity(expected.text, expected.options);
  const stem = similarStem(expected.text);
  let candidate: GradeDoc | undefined;
  let identical = false;
  function consider(doc: GradeDoc) {
    if (
      !doc.name.startsWith(prefix) ||
      !isId(doc.name.slice(prefix.length)) ||
      doc.fields.teacherId?.stringValue !== owner ||
      !doc.updateTime
    )
      throw Error();
    if (doc.name === prefix + id) return;
    const title = doc.fields.text?.stringValue;
    if (!title || similarStem(title) !== stem) return;
    const options = list(doc.fields.options).map(
      (v) => v.mapValue?.fields?.text?.stringValue ?? "",
    );
    const match = copyIdentity(title, options) === exact;
    if (!candidate || (match && !identical)) {
      candidate = doc;
      identical = match;
    }
  }
  async function search(field: string, value: string) {
    const rows = await queryRows(
      await firestore(env, "runQuery", {
        transaction,
        structuredQuery: {
          from: [{ collectionId: "questions" }],
          where: {
            compositeFilter: {
              op: "AND",
              filters: [equal("teacherId", owner), equal(field, value)],
            },
          },
          limit: 2,
        },
      }),
    );
    for (const row of rows) if (row.document) consider(row.document);
  }
  await search("copyExact", keys.copyExact.stringValue);
  if (!identical && typeof hint === "string" && isId(hint) && hint !== id) {
    const documents = [prefix + hint];
    const rows = await firestoreRows<DocumentRow>(
      await firestore(env, "batchGet", { transaction, documents }),
    );
    const pair = orderedDocuments(documents, rows);
    if (!pair) throw Error();
    const doc = pair[0].found;
    if (doc?.fields.teacherId?.stringValue === owner) consider(doc);
  }
  if (!identical && new TextEncoder().encode(expected.text).length <= 1500)
    await search("text", expected.text);
  if (!candidate) await search("copyStem", keys.copyStem.stringValue);
  if (!candidate) {
    if (accepted)
      return Response.json(
        {
          code: "COPY_CHANGED",
          error:
            "Avval ko‘rilgan nusxa o‘zgardi yoki o‘chirildi. Qayta tekshirib saqlang.",
        },
        { status: 409 },
      );
    return;
  }

  const otherId = candidate.name.slice(prefix.length);
  const documents = [root + "/answerKeys/" + otherId];
  const rows = await firestoreRows<DocumentRow>(
    await firestore(env, "batchGet", { transaction, documents }),
  );
  const pair = orderedDocuments(documents, rows);
  if (!pair) throw Error();
  const key = pair[0].found;
  if (key && (key.fields.teacherId?.stringValue !== owner || !key.updateTime))
    throw Error();
  const fields = candidate.fields;
  const options = list(fields.options).map((o) => ({
    id: o.mapValue?.fields?.id?.stringValue,
    text: o.mapValue?.fields?.text?.stringValue,
  }));
  const checked = gradingQuestion(fields, key?.fields.correct);
  const correct = checked?.correct ?? [];
  const sameAnswer = checked
    ? answerIdentity(correct.map((k) => checked.options.get(k)!)) ===
      answerIdentity(
        expected.options.filter((_, i) =>
          expected.correct.includes(optionId(i)),
        ),
      )
    : null;
  const token = await signText(
    await pageKey(env, "bank-copy", [owner, id]),
    JSON.stringify([
      revision,
      expected,
      otherId,
      candidate.updateTime,
      key?.updateTime,
      printVersion,
    ]),
  );
  if (token === accepted) return;
  return Response.json(
    {
      code: "BANK_COPY",
      token,
      identical,
      sameAnswer,
      question: {
        id: otherId,
        topic: fields.topic?.stringValue,
        text: fields.text?.stringValue,
        options,
        correct,
      },
      error: identical
        ? "Bankda aynan shu savol bor."
        : "Bankda o‘xshash savol bor.",
    },
    { status: 409, headers: { "Cache-Control": "private, no-store" } },
  );
}
