import { historyAttemptId, readAttemptId, staleAttempt } from "./attemptId";
import { currentGrade, versionOf, type GradeFields as Fields } from "./grades";
import type { HistoryStore } from "./historyStore";
import { reviewAnswers } from "./studentAnswers";

const missing = () =>
  Response.json({ error: "Urinish topilmadi" }, { status: 404 });
const validId = (id: string) => /^[\w-]{1,250}$/.test(id);

async function changes(store: HistoryStore, test: Fields, attemptId: string) {
  const docs = await store.query("gradeChanges", { attemptId }, [
    "before",
    "after",
    "keyVersion",
    "jobId",
  ]);
  // Tugallanmagan yoki eskirgan ish ham vaqtincha gradeChanges yozishi mumkin.
  const rows = docs
    .map((doc) => doc.fields)
    .filter(
      (f) =>
        versionOf(f) <= versionOf(test) && validId(f.jobId?.stringValue ?? ""),
    );
  const paths = [
    ...new Set(rows.map((f) => "auditLog/" + f.jobId.stringValue)),
  ];
  if (!paths.length) return [];
  const audits = await store.read(paths, [
    "action",
    "testId",
    "teacherId",
    "jobId",
    "status",
    "reason",
    "keyVersion",
    "finishedAt",
  ]);
  return rows
    .flatMap((f) => {
      const audit = audits("auditLog/" + f.jobId.stringValue)?.fields;
      if (
        audit?.action?.stringValue !== "changeKey" ||
        audit.status?.stringValue !== "done" ||
        audit.testId?.stringValue !== store.testId ||
        audit.teacherId?.stringValue !== test.teacherId.stringValue ||
        audit.jobId?.stringValue !== f.jobId.stringValue ||
        versionOf(audit) !== versionOf(f)
      )
        return [];
      return [
        {
          version: versionOf(f),
          before: Number(f.before?.integerValue),
          after: Number(f.after?.integerValue),
          reason: audit.reason?.stringValue,
          at: audit.finishedAt?.timestampValue,
        },
      ];
    })
    .sort((a, b) => a.version - b.version);
}

// Bu funksiya faqat test egasi tekshirilgandan so‘ng chaqiriladi.
export async function reviewAttempt(
  request: Request,
  store: HistoryStore,
  test: Fields,
) {
  const { testId, studentId, currentPath } = store;
  const archive = new URL(request.url).searchParams.get("archiveId");
  const attemptId = request.headers.get("X-Attempt-Id");
  if (archive !== null && !validId(archive)) return missing();
  if (!attemptId || !validId(attemptId)) return staleAttempt();
  const path = archive ? "attemptHistory/" + archive : currentPath;
  const doc = await store.readOne(path);
  if (!doc || !store.belongs(doc.fields)) return missing();
  if (
    (archive ? historyAttemptId(doc) : readAttemptId(doc.fields)) !== attemptId
  )
    return staleAttempt();
  const sheet = currentGrade(test, doc.fields);
  if (sheet.status?.stringValue !== "submitted")
    return Response.json(
      { error: "Urinish hali yakunlanmagan" },
      { status: 409 },
    );

  const content = "testContent/" + testId,
    key = "testKeys/" + testId;
  const slot = `permissions/${testId}_${studentId}`;
  const permissionId = sheet.permissionId?.stringValue;
  const permissionPath = "permissionHistory/" + permissionId;
  const flagId = attemptId.startsWith("legacy-")
    ? Date.parse(sheet.startedAt?.timestampValue ?? "")
    : attemptId;
  const flagPath = `attemptFlags/${testId}_${studentId}_${flagId}`;
  const [get, added, regrades] = await Promise.all([
    store.read([
      content,
      key,
      flagPath,
      ...(permissionId && validId(permissionId) ? [slot, permissionPath] : []),
    ]),
    store.query(
      "auditLog",
      { action: "addTime", attemptId, teacherId: test.teacherId.stringValue! },
      ["minutes"],
    ),
    changes(store, test, attemptId),
  ]);
  const permission = [get(slot), get(permissionPath)].find(
    (p) =>
      p &&
      store.belongs(p.fields) &&
      p.fields.permissionId?.stringValue === permissionId &&
      p.fields.status?.stringValue === "used" &&
      p.fields.attemptId?.stringValue === attemptId,
  )?.fields;
  const flag = get(flagPath)?.fields;
  const sameFlag =
    flag &&
    store.belongs(flag) &&
    (flag.attemptId?.stringValue === attemptId ||
      (!flag.attemptId &&
        attemptId.startsWith("legacy-") &&
        flag.startedAt?.stringValue === sheet.startedAt?.timestampValue));
  const keys = get(key)?.fields;
  const consistent =
    keys &&
    versionOf(keys) === versionOf(test) &&
    versionOf(sheet) === versionOf(test);
  const minutes = added.map((doc) => Number(doc.fields.minutes?.integerValue));
  return Response.json(
    {
      attemptId,
      answers: consistent
        ? reviewAnswers(get(content)?.fields, keys, sheet)
        : null,
      keyVersion:
        consistent && sheet.keyVersion?.integerValue ? versionOf(sheet) : null,
      extraMinutes:
        minutes.length && minutes.every((n) => Number.isInteger(n) && n > 0)
          ? minutes.reduce((a, b) => a + b, 0)
          : null,
      leaves: sameFlag ? Number(flag.leaves?.integerValue) : null,
      permissionType: sheet.permissionType?.stringValue,
      permissionReason: permission?.reason?.stringValue,
      regrades,
    },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}
