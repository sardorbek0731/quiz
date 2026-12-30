import type { Env } from "./auth";
import type { ServiceEnv } from "./google";
import { isId, validTime } from "./draft";
import { integer, type GradeDoc, type GradeFields } from "./grades";
import { historyReader } from "./historyStore";

const actions = [
  "publish",
  "extend",
  "shorten",
  "reopen",
  "close",
  "cancel",
  "archive",
  "restore",
] as const;
type Action = (typeof actions)[number];
const pageSize = 10;
const path = (id: string, number: number) =>
  `auditLog/schedule_${id}_${number}`;
function countOf(test: GradeDoc) {
  if (!test.fields.scheduleCount) return 0;
  const count = integer(test.fields.scheduleCount);
  return count > 0 ? count : NaN;
}

// Test versiyasi va jurnal raqami bitta tranzaksiyada almashadi.
// Bir vaqtdagi amallar ham tartibini saqlaydi, sahifaga indeks kerak emas.
export function scheduleRecord(
  root: string,
  test: GradeDoc,
  action: Action,
  details: GradeFields,
) {
  const id = test.name.split("/").pop()!;
  const number = countOf(test) + 1;
  if (!Number.isSafeInteger(number) || (action === "publish" && number !== 1))
    return fail("Jadval tarixini tekshirib bo‘lmadi.", 503);
  const count = { integerValue: String(number) };
  return {
    count,
    write: {
      currentDocument: { exists: false },
      update: {
        name: root + "/" + path(id, number),
        fields: {
          at: { timestampValue: new Date(Date.now()).toISOString() },
          ...details,
          action: { stringValue: "test:" + action },
          teacherId: test.fields.teacherId,
          testId: { stringValue: id },
          scheduleNumber: count,
        },
      },
    },
  };
}

const projection = [
  "action",
  "testId",
  "teacherId",
  "scheduleNumber",
  "at",
  "opensAt",
  "previousClose",
  "closesAt",
  "validBefore",
  "reason",
  "affected",
  "closeMode",
  "stopped",
  "continuing",
];

function closeCounts(f: GradeFields) {
  const stopped = integer(f.stopped);
  const continuing = integer(f.continuing);
  if (
    !Number.isSafeInteger(stopped) ||
    !Number.isSafeInteger(continuing) ||
    f.closeMode?.stringValue !== (stopped ? "finish" : "entry")
  )
    throw new Error("Yopish tafsilotlari mos emas.");
  return { stopped, continuing };
}

function entry(doc: GradeDoc, id: string, owner: string, number?: number) {
  const f = doc.fields;
  const action = actions.find((a) => f.action?.stringValue === "test:" + a);
  const at = f.at?.timestampValue;
  if (
    !action ||
    f.testId?.stringValue !== id ||
    f.teacherId?.stringValue !== owner ||
    !at ||
    !validTime(at) ||
    (number !== undefined && integer(f.scheduleNumber) !== number)
  )
    throw new Error("Jadval yozuvi mos emas.");
  const basic = { action, at, reason: f.reason?.stringValue };
  const opensAt = f.opensAt?.timestampValue;
  const previousClose = f.previousClose?.timestampValue;
  const closesAt = f.closesAt?.timestampValue;
  if (action === "publish") {
    if (
      !opensAt ||
      !validTime(opensAt) ||
      !closesAt ||
      !validTime(closesAt) ||
      Date.parse(opensAt) >= Date.parse(closesAt) ||
      number !== 1
    )
      throw new Error("Dastlabki jadval noto‘g‘ri.");
    return { ...basic, opensAt, closesAt };
  }
  if (action === "cancel" || action === "archive" || action === "restore")
    return basic;
  // Eski test:extend yozuvi qisqartirish yoki qayta ochish ham bo‘lishi mumkin.
  if (number === undefined && !previousClose && !closesAt && !f.validBefore) {
    if (action === "close")
      return {
        ...basic,
        action: "legacyClose",
        ...(f.closeMode && closeCounts(f)),
      };
    return { ...basic, action: "change" };
  }
  if (
    !previousClose ||
    !validTime(previousClose) ||
    !closesAt ||
    !validTime(closesAt)
  )
    throw new Error("Jadval vaqti noto‘g‘ri.");
  const difference = Date.parse(closesAt) - Date.parse(previousClose);
  if (action === "close") {
    const counts = closeCounts(f);
    if (difference > 0 || (!counts.stopped && difference === 0))
      throw new Error("Yopilish vaqti mos emas.");
    return difference === 0
      ? { ...basic, action: "finish", ...counts }
      : { ...basic, previousClose, closesAt, ...counts };
  }
  const limit = f.validBefore?.timestampValue;
  if (
    !limit ||
    !validTime(limit) ||
    !validTime(doc.updateTime) ||
    (action === "shorten" ? difference >= 0 : difference <= 0)
  )
    throw new Error("Muddat o‘zgarishini tekshirib bo‘lmadi.");
  // Jurnal hujjati test bilan birga yoziladi va keyin o‘zgarmaydi.
  // Kech qolgan yozuvni effectiveTest ham kuchga kiritmaydi.
  if (Date.parse(doc.updateTime) >= Date.parse(limit))
    return { ...basic, action: "late", previousClose };
  const affected = integer(f.affected);
  if (!Number.isSafeInteger(affected))
    throw new Error("Urinishlar soni noto‘g‘ri.");
  return { ...basic, previousClose, closesAt, affected };
}

const fail = (error: string, status: number) =>
  Response.json({ error }, { status });
export async function scheduleHistory(
  request: Request,
  env: Env & ServiceEnv,
  teacherId: string,
) {
  const params = new URL(request.url).searchParams;
  const testId = params.get("id") ?? "";
  const before = params.get("before");
  const missing = () => fail("Test topilmadi.", 404);
  if (request.method !== "GET" || !isId(testId)) return missing();
  try {
    const reader = historyReader(env, { testId, teacherId });
    const test = await reader.readOne("tests/" + testId, [
      "teacherId",
      "status",
      "scheduleCount",
    ]);
    if (
      !test ||
      test.fields.teacherId?.stringValue !== teacherId ||
      !["published", "cancelled", "archived"].includes(
        test.fields.status?.stringValue ?? "",
      )
    )
      return missing();
    if (!reader.readTime || !validTime(reader.readTime))
      throw new Error("O‘qish vaqti yo‘q.");
    if (params.get("revision") !== test.updateTime)
      return fail("Test o‘zgardi. Ro‘yxatni yangilang.", 409);
    const count = countOf(test);
    if (!Number.isSafeInteger(count))
      throw new Error("Jadval raqami noto‘g‘ri.");
    if (
      before !== null &&
      (!/^[1-9]\d*$/.test(before) ||
        Number(before) > count ||
        Number(before) <= 1)
    )
      return fail("Tarix sahifasi noto‘g‘ri.", 400);
    const last = before === null ? count : Number(before) - 1;
    const items: ReturnType<typeof entry>[] = [];
    const numbers = Array.from(
      { length: Math.min(last, pageSize) },
      (_, i) => last - i,
    );
    if (last) {
      const read = await reader.read(
        numbers.map((n) => path(testId, n)),
        projection,
      );
      for (const n of numbers) {
        const doc = read(path(testId, n));
        if (!doc) throw new Error("Jadval yozuvi topilmadi.");
        items.push(entry(doc, testId, teacherId, n));
      }
    }
    const next = last > pageSize ? numbers.at(-1) : null;
    const legacy = !next && items.at(-1)?.action !== "publish";
    if (legacy) {
      // Avval e’lon qilingan testda raqamsiz yozuvlarni ham bir marta olamiz.
      const docs = await reader.query(
        "auditLog",
        { action: actions.map((a) => "test:" + a) },
        projection,
      );
      const old = docs.filter((d) => !d.fields.scheduleNumber);
      // Hisoblagich yo‘qolgan bo‘lsa, raqamlangan tarixni bo‘sh deb ko‘rsatmaymiz.
      if (docs.length - old.length !== count)
        throw new Error("Jadval yozuvlari soni mos emas.");
      old.sort(
        (a, b) =>
          Date.parse(b.updateTime) - Date.parse(a.updateTime) ||
          b.updateTime.localeCompare(a.updateTime),
      );
      for (const doc of old) items.push(entry(doc, testId, teacherId));
    }
    return Response.json(
      { items, next, legacy },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch {
    return fail(
      "Jadval tarixini to‘liq yuklab bo‘lmadi. Qayta urinib ko‘ring.",
      503,
    );
  }
}
