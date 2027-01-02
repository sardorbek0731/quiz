export const printVersion = "v4:";

const ordinary =
  /[\s\x21-\x7e\p{Script=Latin}\p{Script=Cyrillic}‘’ʻʼ²³¹\u2070-\u209f]/u;

// To‘liq kenglikdagi ASCII ni tenglashtiramiz. NFKC daraja va indekslarni
// ham oddiy raqamlarga aylantiradi, masalan 2² va 22 teng bo‘lib qoladi.
export function questionText(text = "") {
  return (
    text
      .replace(/[\u00ad\u200b\u2060\ufeff\p{Bidi_Control}]/gu, "")
      .replace(/[\uff01-\uff5e]/gu, (c) =>
        String.fromCharCode(c.charCodeAt(0) - 0xfee0),
      )
      // Compose accents before checking the preceding letter, then again if
      // a removed mark had separated the letter and its accent.
      .normalize("NFC")
      .replace(
        /(?:[\u200c\u200d]|[\ufe00-\ufe0f\u034f])+/gu,
        (run: string, offset: number, source: string) => {
          const next = source[offset + run.length];
          if (
            next === "\u20e3" ||
            (offset && !ordinary.test(source[offset - 1]))
          )
            return run;
          // Preserve joiners in emoji and scripts such as Persian.
          return next && !ordinary.test(next)
            ? run.replace(/[\ufe00-\ufe0f\u034f]/gu, "")
            : "";
        },
      )
      .normalize("NFC")
      .replace(
        /(?<=[OoGg])['‘’ʻʼ](?=\p{Script=Latin})|(?<=\p{Script=Latin}[OoGg])['‘’ʻʼ]/gu,
        "ʻ",
      )
      .trim()
      .replace(/\s+/gu, " ")
  );
}

// Only an advisory match. Never use this for key corrections or scoring.
export function similarStem(value: string) {
  const normalized = questionText(value);
  return (
    normalized
      .toLowerCase()
      .replace(/\s+/gu, "")
      .replace(/[.?!]+$/u, "") || normalized
  );
}

export function copyIdentity(text: string, options: string[]) {
  return JSON.stringify([
    questionText(text),
    options.map((v) => questionText(v)).sort(),
  ]);
}

export function answerIdentity(answers: string[]) {
  return JSON.stringify(answers.map((v) => questionText(v)).sort());
}

export type CopyInput = {
  number: number;
  text: string;
  options: string[];
  answers: string[];
};
export function copyGroups(questions: CopyInput[]) {
  const byContent = new Map<
    string,
    { numbers: number[]; answer: string; conflict: number }
  >();
  const byStem = new Map<string, number[]>();
  for (const q of questions) {
    const id = copyIdentity(q.text, q.options);
    const answer = answerIdentity(q.answers);
    const exact = byContent.get(id) ?? { numbers: [], answer, conflict: 0 };
    exact.numbers.push(q.number);
    if (exact.answer !== answer && !exact.conflict) exact.conflict = q.number;
    byContent.set(id, exact);
    // One representative per exact group, so linked copies never appear
    // in the list of independently graded similar questions.
    if (exact.numbers.length === 1) {
      const stem = similarStem(q.text);
      const similar = byStem.get(stem) ?? [];
      similar.push(q.number);
      byStem.set(stem, similar);
    }
  }
  const duplicates: number[][] = [],
    conflicts: number[][] = [];
  for (const group of byContent.values()) {
    if (group.conflict) conflicts.push([group.numbers[0], group.conflict]);
    else if (group.numbers.length > 1) duplicates.push(group.numbers);
  }
  const similar = [...byStem.values()].filter((g) => g.length > 1);
  return { duplicates, conflicts, similar };
}
