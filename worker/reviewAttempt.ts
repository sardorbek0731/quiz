import { historyAttemptId, readAttemptId, staleAttempt } from "./attemptId";
import { currentGrade, versionOf, type GradeFields as Fields } from "./grades";
import type { HistoryStore } from "./historyStore";
import { reviewAnswers } from "./studentAnswers";
import { gradeHistory, checkedChanges } from "./gradeHistory";

const missing = () =>
  Response.json({ error: "Urinish topilmadi" }, { status: 404 });
const validId = (id: string) => /^[\w-]{1,250}$/.test(id);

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
    store
      .query(
        "auditLog",
        {
          action: "addTime",
          attemptId,
          teacherId: test.teacherId.stringValue!,
        },
        ["minutes"],
      )
      .catch(() => null),
    gradeHistory(store, test, [attemptId])
      .then((changes) => checkedChanges(changes, attemptId, sheet))
      .catch(() => null),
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
  const answers = reviewAnswers(
    get(content)?.fields,
    get(key)?.fields,
    sheet,
    test,
  );
  const minutes = (added ?? []).map((doc) =>
    Number(doc.fields.minutes?.integerValue),
  );
  return Response.json(
    {
      attemptId,
      answers,
      keyVersion:
        answers && sheet.keyVersion?.integerValue ? versionOf(sheet) : null,
      extraMinutes:
        minutes.length && minutes.every((n) => Number.isInteger(n) && n > 0)
          ? minutes.reduce((a, b) => a + b, 0)
          : null,
      exits: sameFlag ? Number(flag.exits?.integerValue ?? 0) : null,
      leaves: sameFlag ? Number(flag.leaves?.integerValue) : null,
      permissionType: sheet.permissionType?.stringValue,
      permissionReason: permission?.reason?.stringValue,
      regrades: regrades ?? [],
      ...((!added || !regrades) && { historyUnavailable: true }),
    },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}
