import type { GradeFields, GradeDoc } from "./grades";

export function belongsTo(
  fields: GradeFields,
  testId: string,
  studentId: string,
  teacherId: string | undefined,
) {
  return (
    fields.testId?.stringValue === testId &&
    fields.studentId?.stringValue === studentId &&
    (!fields.teacherId || fields.teacherId.stringValue === teacherId)
  );
}

// Joriy hujjat manzili egani mustaqil tasdiqlaydi. Eski urinishlarda
// o‘qituvchi maydoni yoki alohida urinish raqami bo‘lmasligi mumkin.
export function isCurrentAttempt(
  doc: Pick<GradeDoc, "name" | "fields">,
  test: Pick<GradeDoc, "name" | "fields">,
) {
  const testId = test.name.split("/").pop()!;
  const uid = doc.fields.studentId?.stringValue;
  return (
    !!uid &&
    doc.name.endsWith(`/attempts/${testId}_${uid}`) &&
    belongsTo(doc.fields, testId, uid, test.fields.teacherId?.stringValue) &&
    !!readAttemptId(doc.fields)
  );
}

export function isArchivedAttempt(doc: GradeDoc, test: GradeDoc) {
  const id = doc.fields.attemptId?.stringValue;
  const uid = doc.fields.studentId?.stringValue;
  return (
    !!uid &&
    (!id || doc.name.endsWith("/attemptHistory/" + id)) &&
    belongsTo(
      doc.fields,
      test.name.split("/").pop()!,
      uid,
      test.fields.teacherId?.stringValue,
    )
  );
}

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

export const matchesWindow = (request: Request, fields: GradeFields) =>
  request.headers.get("X-Attempt-Window") ===
  (fields.windowId?.stringValue ?? null);

export const deviceChanged = () =>
  Response.json(
    { code: "DEVICE_CHANGED", error: "Test boshqa qurilmada ochilgan." },
    { status: 409 },
  );

export function checkOwner(request: Request, fields: GradeFields) {
  const device = fields.deviceId?.stringValue;
  if (device && device !== request.headers.get("X-Device"))
    return deviceChanged();
  if (!matchesWindow(request, fields)) return windowChanged();
}

export const windowChanged = (currentWindow?: string) =>
  Response.json(
    {
      code: "WINDOW_CHANGED",
      currentWindow,
      error: "Test boshqa oynada ochilgan. Testlar ro‘yxatini yangilang.",
    },
    { status: 409 },
  );

export const staleAttempt = () =>
  Response.json(
    {
      error: "Urinish o‘zgardi. Ro‘yxatni yangilab, qayta oching.",
      code: "STALE_ATTEMPT",
    },
    { status: 412 },
  );
