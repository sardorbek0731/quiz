import type { GradeDoc as Doc, GradeFields as Fields } from "./grades";
import { reopeningFields } from "./timing";
import { scheduleChange } from "./groups";

export const round = (fields: Fields) =>
  Number(
    fields.resultsRound?.integerValue ??
      (fields.results?.stringValue === "manual" &&
      fields.resultsPublished?.booleanValue
        ? 1
        : 0),
  );

export const resultReleased = (test: Fields, attempt: Fields) =>
  round(attempt) < round(test);

// afterAll tekshiruvi o‘qiyotgan varaqlardan foydalanamiz. E’lon huquqi
// yopilish va oxirgi baholashning kechrog‘ida paydo bo‘ladi.
export function releaseStats(test: Fields) {
  const data: Fields = {};
  let latest = Date.parse(test.closesAt?.timestampValue ?? "");
  let count = 0;
  return {
    data,
    include(sheet: Fields) {
      if (resultReleased(test, sheet)) return;
      data.count = { integerValue: String(++count) };
      latest = Math.max(
        latest,
        Date.parse(sheet.gradedAt?.timestampValue ?? ""),
      );
      if (Number.isFinite(latest))
        data.releasedAt = { timestampValue: new Date(latest).toISOString() };
      else delete data.releasedAt;
    },
  };
}

const nextResultsRound = (fields: Fields) => ({
  integerValue: String(round(fields) + 1),
});

// Eski jadvalni yangi vaqt bilan solishtirish vaqtincha ballni ochishi mumkin.
export function snapshotTime(readTime?: string) {
  return readTime ? Date.parse(readTime) : Date.now();
}

// Jadval yoki bahoning o‘zi tranzaksiyadagi birinchi yozuv bo‘lishi kerak.
export async function firstWriteTime(saved: Response) {
  const result = (await saved.json().catch(() => null)) as {
    writeResults?: { updateTime?: string }[];
  } | null;
  return result?.writeResults?.[0]?.updateTime;
}

// Firestore updateTime jadval qachon kuchga kirganini bildiradi.
// Yangi jadval kech yozilsa, birinchi o‘qishdan boshlab eski muddat
// amal qiladi. validBefore bo‘lmagan eski uzaytirishlarda esa oldin
// ochilgan davr va avvalgi urinishlar chegarasi saqlanishi kerak.
function boundaryFields(test: Doc): Fields {
  const boundary = test.fields.scheduleBoundary?.mapValue?.fields;
  if (!boundary) return {};
  const at = Date.parse(test.updateTime);
  if (boundary.validBefore) {
    const before = Date.parse(boundary.validBefore.timestampValue!);
    if (!Number.isFinite(at) || !Number.isFinite(before))
      throw new Error("Jadval saqlangan vaqtni tekshirib bo‘lmadi.");
    return at < before ? {} : { closesAt: boundary.closesAt };
  }
  const cutoff = Date.parse(boundary.closesAt.timestampValue!);
  if (!Number.isFinite(at) || !Number.isFinite(cutoff))
    throw new Error("Jadval saqlangan vaqtni tekshirib bo‘lmadi.");
  if (at < cutoff) return {};
  return {
    ...reopeningFields(test.fields, boundary.closesAt),
    ...(boundary.nextRound && { resultsRound: boundary.nextRound }),
  };
}

// O‘qishning o‘zi bazani o‘zgartirmaydi. Qayta o‘qishda bir xil raqam olinadi.
export function effectiveTest<T extends Doc | undefined>(test: T): T {
  // Arxiv ro‘yxat uchun alohida holat. Ball, tahlil va tarix avvalgi
  // e’lon yoki bekor qilish qoidalari bilan o‘qiladi.
  if (test?.fields.status?.stringValue === "archived") {
    const status = test.fields.archive?.mapValue?.fields?.status;
    if (
      status?.stringValue === "published" ||
      status?.stringValue === "cancelled"
    )
      return { ...test, fields: { ...test.fields, status } };
  }
  return test?.fields.scheduleBoundary
    ? { ...test, fields: { ...test.fields, ...boundaryFields(test) } }
    : test;
}

// E’lon qilingan testga keyingi har qanday yozuv avval eski chegarani
// mustahkamlaydi. Keyingi updateTime eski jadvalga ta’sir qilmaydi.
export type Release =
  | { cause: "manual"; count: number }
  | {
      cause: "afterAll" | "entry" | "reopen";
      count?: never;
      stats?: Fields;
    };
export function testWrites(test: Doc, changes: Fields, release?: Release) {
  const previous = boundaryFields(test);
  const fields: Fields = { ...previous, ...changes };
  if (release) fields.resultsRound = nextResultsRound(test.fields);
  const fieldPaths = Object.keys(fields);
  if (test.fields.archive && changes.status && !changes.archive)
    fieldPaths.push("archive");
  if (test.fields.scheduleBoundary && !changes.scheduleBoundary)
    fieldPaths.push("scheduleBoundary");
  const update = {
    update: { name: test.name, fields },
    updateMask: { fieldPaths },
    currentDocument: { updateTime: test.updateTime },
  };
  // Kech saqlangan uzaytirishda qaror jadvalning o‘zida turadi. Chegarani
  // almashtirish bilan birga uni alohida, o‘zgarmas jurnalga ko‘chiramiz.
  return [
    update,
    ...(previous.resultsRound
      ? [
          releaseRecord(
            test,
            {
              cause: "reopen",
              stats:
                test.fields.scheduleBoundary.mapValue?.fields?.releaseStats
                  ?.mapValue?.fields,
            },
            previous,
            test.updateTime,
          ),
        ]
      : []),
    ...(release ? [releaseRecord(test, release, fields)] : []),
    // Ochiq panel guruh versiyasini tekshiradi. E’lon, tahlil va yangi
    // baholar faqat saqlangandan so‘ng birga ko‘rinsin.
    ...(release || changes.analysisOpenedAt || changes.gradeSet
      ? [
          scheduleChange(
            test.name.slice(0, test.name.lastIndexOf("/tests/")) +
              "/groups/" +
              test.fields.groupId.stringValue,
          ),
        ]
      : []),
  ];
}

function releaseRecord(
  test: Doc,
  release: Release,
  roundFields: Fields,
  scheduleChangedAt?: string,
) {
  const { cause, count } = release;
  const fields = test.fields;
  const number = roundFields.resultsRound;
  const root = test.name.slice(0, test.name.lastIndexOf("/tests/"));
  const id = test.name.split("/").pop()!;
  return {
    update: {
      name: root + "/resultReleases/" + id + "_" + number.integerValue,
      fields: {
        testId: { stringValue: id },
        teacherId: fields.teacherId,
        mode: fields.results ?? { stringValue: "afterClose" },
        cause: { stringValue: cause },
        resultsRound: number,
        closesAt:
          cause === "reopen" ? roundFields.closedThrough : fields.closesAt,
        ...(scheduleChangedAt && {
          scheduleChangedAt: { timestampValue: scheduleChangedAt },
        }),
        keyVersion: fields.keyVersion ?? { integerValue: "1" },
        ...(release.cause !== "manual" && release.stats),
        ...(count !== undefined && { count: { integerValue: String(count) } }),
      },
    },
    currentDocument: { exists: false },
  };
}
