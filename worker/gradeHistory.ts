import { integer, versionOf, type GradeFields as Fields } from "./grades";
import type { HistoryStore } from "./historyStore";

export function checkedChanges(
  rows: Awaited<ReturnType<typeof gradeHistory>>,
  id: string,
  sheet: Fields,
) {
  const all = rows.filter((c) => c.attemptId === id);
  const version = versionOf(sheet);
  const total = integer(sheet.total);
  const score = integer(sheet.score);
  const initial = sheet.initialKeyVersion
    ? integer(sheet.initialKeyVersion)
    : undefined;
  const correction = integer(sheet.correction?.mapValue?.fields?.keyVersion);
  if (
    (initial !== undefined && all.length !== version - initial) ||
    (correction >= 2 &&
      !all.some(
        (c) => c.version === correction && c.released && c.before !== c.after,
      )) ||
    all.some(
      (c, i) =>
        c.total !== total ||
        c.version !== version - all.length + i + 1 ||
        c.after !== (all[i + 1]?.before ?? score) ||
        c.released === undefined ||
        (i > 0 && all[i - 1].released && !c.released),
    )
  )
    throw new Error("Baho tarixi uzilgan");
  return all;
}

// Tugallanmagan yoki eskirgan ish ham vaqtincha gradeChanges yozishi mumkin.
// O‘zgarmagan ballar ham versiyalar ketma-ketligini tekshirishga kerak.
export async function gradeHistory(
  store: HistoryStore,
  test: Fields,
  attemptIds: string[],
) {
  if (!attemptIds.length || versionOf(test) === 1) return [];
  const docs = await store.query(
    "gradeChanges",
    { attemptId: attemptIds.length === 1 ? attemptIds[0] : attemptIds },
    [
      "testId",
      "studentId",
      "attemptId",
      "before",
      "after",
      "total",
      "released",
      "keyVersion",
      "jobId",
    ],
  );
  const rows = docs
    .map((d) => d.fields)
    .filter((f) => versionOf(f) <= versionOf(test));
  if (!rows.length) return [];
  const invalid = () => new Error("Qayta baholash tarixi mos emas.");
  const paths = new Set<string>();
  for (const f of rows) {
    if (
      !store.belongs(f) ||
      !attemptIds.includes(f.attemptId?.stringValue ?? "") ||
      !/^[-\w]{1,250}$/.test(f.jobId?.stringValue ?? "")
    )
      throw invalid();
    paths.add("auditLog/" + f.jobId.stringValue);
  }
  const audits = await store.read(
    [...paths],
    [
      "action",
      "testId",
      "teacherId",
      "jobId",
      "status",
      "reason",
      "keyVersion",
      "at",
      "finishedAt",
    ],
  );
  const seen = new Set<string>();
  return rows
    .flatMap((f) => {
      const audit = audits("auditLog/" + f.jobId.stringValue)?.fields;
      const version = versionOf(f);
      if (
        audit?.action?.stringValue !== "changeKey" ||
        audit.testId?.stringValue !== store.testId ||
        audit.teacherId?.stringValue !== test.teacherId.stringValue ||
        audit.jobId?.stringValue !== f.jobId.stringValue ||
        versionOf(audit) !== version
      )
        throw invalid();
      if (
        audit.status?.stringValue === "stale" ||
        audit.status?.stringValue === "running"
      )
        return [];
      const before = integer(f.before),
        after = integer(f.after),
        total = integer(f.total);
      const attemptId = f.attemptId.stringValue!;
      const key = attemptId + "/" + version;
      if (
        audit.status?.stringValue !== "done" ||
        (version === versionOf(test) &&
          test.gradeSet?.stringValue !== f.jobId.stringValue) ||
        seen.has(key) ||
        ![before, after, total, version].every(Number.isSafeInteger) ||
        before > total ||
        after > total ||
        total < 1 ||
        version < 2
      )
        throw invalid();
      seen.add(key);
      return [
        {
          attemptId,
          version,
          before,
          after,
          total,
          released: f.released?.booleanValue,
          reason: audit.reason?.stringValue,
          confirmedAt: audit.at?.timestampValue,
          at: audit.finishedAt?.timestampValue,
        },
      ];
    })
    .sort((a, b) => a.version - b.version);
}
