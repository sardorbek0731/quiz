// Raqamlar o‘quvchiga ko‘rsatilgan tartibda. Bo‘sh massiv ham javobsiz.
export function answerSummary(
  questions: { id: string }[],
  answers: Record<string, string[]>,
  waiting: string[],
  conflicts: Record<string, string[]>,
) {
  const pending = new Set([...waiting, ...Object.keys(conflicts)]);
  const unanswered: number[] = [];
  let saved = 0;
  questions.forEach(({ id }, index) => {
    if (!answers[id]?.length) unanswered.push(index + 1);
    else if (!pending.has(id)) saved++;
  });
  return { total: questions.length, saved, unanswered, pending: pending.size };
}
