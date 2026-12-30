import type { Env } from "./auth";
import type { ServiceEnv } from "./google";
import type { GradeDoc, GradeFields } from "./grades";
import { currentGrade, validGrade } from "./grades";
import { isCurrentAttempt } from "./attemptId";
import { testDocuments } from "./manualResults";
import { permissionState } from "./permissions";
import { isReleased } from "./resultRelease";
import { entryWindow } from "./timing";

const reject = (error: string) =>
  Response.json({ error, code: "ARCHIVE_BLOCKED" }, { status: 409 });
const unknown = () =>
  Response.json(
    {
      error: "Arxivlash shartlarini tekshirib bo‘lmadi. Qayta urinib ko‘ring.",
    },
    { status: 503 },
  );

export async function archiveDecision(
  env: Env & ServiceEnv,
  test: GradeDoc,
  action: "archive" | "restore",
  revision: unknown,
  transaction: string,
  now: number,
  job?: GradeDoc,
): Promise<Response | { fields: GradeFields; audit: GradeFields }> {
  const f = test.fields;
  const status = f.status?.stringValue;
  if (
    !test.updateTime ||
    test.updateTime !== revision ||
    (status !== "published" && status !== "cancelled") ||
    !!f.archive !== (action === "restore")
  )
    return Response.json(
      { error: "Test holati o‘zgardi. Ro‘yxatni yangilang." },
      { status: 409 },
    );

  const archived = { stringValue: "archived" };
  if (action === "restore")
    return {
      fields: { status: f.status },
      audit: { previousStatus: archived, nextStatus: f.status },
    };

  // Bekor qilishning o‘zi urinish va ruxsatlarni to‘xtatgan. Ularning
  // tarixiy hujjatlaridagi "active" va "available" holatlarini o‘zgartirmaymiz.
  if (status === "published") {
    if (entryWindow(f, now) !== "closed")
      return reject("Faqat kirish muddati tugagan testni arxivlash mumkin.");
    const phase = job?.fields.status.stringValue;
    if (phase === "previewing" || phase === "ready")
      return reject(
        "Avval kalit tuzatish hisobotini yakunlang yoki bekor qiling.",
      );

    const id = test.name.split("/").pop()!;
    const [attempts, slots] = await Promise.all([
      testDocuments(env, id, "attempts", { transaction }),
      testDocuments(env, id, "permissions", { transaction }),
    ]);
    const current = new Map<string, GradeFields>();
    for (const doc of attempts) {
      const sheet = currentGrade(f, doc.fields);
      if (!isCurrentAttempt(doc, test)) return unknown();
      if (sheet.status?.stringValue === "active")
        return reject(
          "Barcha urinishlar yakunlanib, baholanishini kuting. Natijalarni yangilang.",
        );
      if (!validGrade(f, sheet) || sheet.needsGradeReview?.booleanValue)
        return reject(
          "Tekshirilishi kerak bo‘lgan baholar bor. Natijalarni tekshiring.",
        );
      // Arxivlashning o‘zi yashirin ballarni e’lon qilmasligi kerak.
      if (!isReleased(f, sheet, now, false))
        return reject(
          f.results?.stringValue === "manual"
            ? "Avval qolgan natijalarni e’lon qiling."
            : "Avval natijalarni ochib, avtomatik e’lon tugaganini tekshiring.",
        );
      current.set(sheet.studentId.stringValue!, sheet);
    }
    for (const { name, fields } of slots) {
      const uid = fields.studentId?.stringValue;
      if (!uid || !name.endsWith("/permissions/" + id + "_" + uid))
        return unknown();
      const state = fields.status?.stringValue;
      if (
        (!state && fields.permissionId) ||
        ((!state || state === "available") &&
          !Number.isFinite(Date.parse(fields.expiresAt?.timestampValue ?? "")))
      )
        return unknown();
      const slot = permissionState(fields, id, uid, current.get(uid), now);
      if (slot.status.stringValue === "available")
        return reject(
          "Amaldagi ruxsatlar bor. Ularning muddati tugashini kuting yoki ularni bekor qiling.",
        );
      if (!["expired", "used", "revoked"].includes(slot.status.stringValue!))
        return unknown();
    }
  }
  return {
    fields: {
      status: archived,
      archive: {
        mapValue: {
          fields: {
            status: f.status,
            at: { timestampValue: new Date(now).toISOString() },
          },
        },
      },
    },
    audit: { previousStatus: f.status, nextStatus: archived },
  };
}
