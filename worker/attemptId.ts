import type { GradeFields, GradeDoc } from "./grades";

// Eski hujjatlar qayta ochilganda ham bir xil ID oladi. Yangi urinishlar
// uchun vaqtga bog'liq bo'lmagan UUID ishlatiladi.
export function readAttemptId(fields: GradeFields) {
  const stored = fields.attemptId?.stringValue;
  if (stored) return stored;
  const start = Date.parse(fields.startedAt?.timestampValue ?? "");
  const testId = fields.testId?.stringValue,
    student = fields.studentId?.stringValue;
  if (!testId || !student || !Number.isFinite(start)) return;
  return `legacy-${testId}_${student}_${start}`;
}

export function attemptIdOf(fields: GradeFields) {
  const id = readAttemptId(fields);
  if (!id) throw new Error("Urinish ma’lumotlari to‘liq emas");
  return id;
}

export function historyAttemptId(doc: GradeDoc) {
  return (
    doc.fields.attemptId?.stringValue ?? "history-" + doc.name.split("/").pop()
  );
}

export const matchesAttempt = (request: Request, fields: GradeFields) =>
  request.headers.get("X-Attempt-Id") === attemptIdOf(fields);

export const staleAttempt = () =>
  Response.json(
    {
      error: "Urinish o‘zgardi. Ro‘yxatni yangilab, qayta oching.",
      code: "STALE_ATTEMPT",
    },
    { status: 412 },
  );
