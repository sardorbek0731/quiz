import type { Env } from "./auth";
import type { ServiceEnv } from "./google";
import { firestore, orderedDocuments, firestoreRows } from "./groups";
import { timeRevision } from "./extraTime";
import { attemptIdOf, isArchivedAttempt, isCurrentAttempt } from "./attemptId";
import {
  permissionInfo,
  permissionState,
  permissionSummary,
  permissionType,
} from "./permissions";
import { answersClosed } from "./timing";
import { isReleased } from "./resultRelease";
import { finalScores } from "./finalScore";
import {
  currentGrade,
  historyGradeFields,
  scorePolicyOf,
  validGrade,
  type GradeDoc as Doc,
  type GradeFields as Fields,
} from "./grades";
import { testDocuments } from "./manualResults";
import type { Member, ResultSnapshot } from "./resultPages";

type Database = Env & ServiceEnv;
function byStudent(rows: Fields[]) {
  const groups = new Map<string, Fields[]>();
  for (const row of rows) {
    const uid = row.studentId.stringValue!;
    const group = groups.get(uid);
    if (group) group.push(row);
    else groups.set(uid, [row]);
  }
  return (uid: string) => groups.get(uid) ?? [];
}

async function readNames(
  env: Database,
  root: string,
  members: Member[],
  readTime: string,
) {
  const paths = new Map(
    members
      .filter((m) => m.status === "removed")
      .map(({ uid }) => [root + "/users/" + uid, uid]),
  );
  const names = new Map<string, string>();
  if (!paths.size) return names;
  const response = await firestore(env, "batchGet", {
    readTime,
    documents: [...paths.keys()],
    mask: { fieldPaths: ["name"] },
  });
  if (!response.ok) throw new Error("O‘quvchilar o‘qilmadi");
  const rows = orderedDocuments(
    [...paths.keys()],
    await firestoreRows(response),
  );
  if (!rows) throw new Error("O‘quvchilar to‘liq olinmadi.");
  for (const { found } of rows) {
    const uid = found && paths.get(found.name);
    const name = found?.fields.name?.stringValue;
    if (uid && name) names.set(uid, name);
  }
  return names;
}

export function needsHistory(
  test: Fields,
  attempt: Fields,
  snapshot: ResultSnapshot,
) {
  return (
    !!attempt.previousReleasedId?.stringValue &&
    (scorePolicyOf(test) === "best" ||
      !validGrade(test, attempt) ||
      !isReleased(
        test,
        attempt,
        Date.parse(snapshot.readTime),
        snapshot.allGraded,
      ))
  );
}

async function pageHistory(
  env: Database,
  root: string,
  testDoc: Doc,
  members: Member[],
  current: Fields[],
  snapshot: ResultSnapshot,
) {
  const testId = testDoc.name.split("/").pop()!;
  const { readTime } = snapshot;
  if (!snapshot.numbered) {
    return testDocuments(
      env,
      testId,
      "attemptHistory",
      { readTime },
      { field: "studentId", ids: members.map((m) => m.uid) },
    );
  }
  const previous = current.filter((row) =>
    needsHistory(testDoc.fields, row, snapshot),
  );
  if (!previous.length) return [];
  if (scorePolicyOf(testDoc.fields) === "best") {
    return testDocuments(
      env,
      testId,
      "attemptHistory",
      { readTime },
      {
        field: "studentId",
        ids: previous.map((row) => row.studentId.stringValue!),
        releasedOnly: true,
      },
    );
  }
  // Oxirgi baho uchun har o‘quvchining faqat bitta ochiq urinishiga murojaat qilamiz.
  const ids = new Set(
    previous
      .map((row) => row.previousReleasedId.stringValue!)
      .filter((id) => !id.includes("/")),
  );
  if (!ids.size) return [];
  const response = await firestore(env, "batchGet", {
    readTime,
    documents: [...ids].map((id) => root + "/attemptHistory/" + id),
    mask: { fieldPaths: historyGradeFields },
  });
  if (!response.ok) throw new Error("Arxiv o‘qilmadi");
  const rows = orderedDocuments(
    [...ids].map((id) => root + "/attemptHistory/" + id),
    await firestoreRows(response),
  );
  if (!rows) throw new Error("Arxiv to‘liq olinmadi.");
  return rows.flatMap((r) => r.found ?? []);
}

export async function resultRows(
  env: Database,
  testDoc: Doc,
  snapshot: ResultSnapshot,
  members: Member[],
  attempts: Doc[],
  slots: Doc[],
  archives?: Doc[],
  archivedPermissions?: Fields[],
) {
  const test = testDoc.fields;
  const root = testDoc.name.slice(0, testDoc.name.lastIndexOf("/tests/"));
  const testId = testDoc.name.split("/").pop()!;
  const { readTime, allGraded } = snapshot;
  const cancelled = test.status.stringValue === "cancelled";
  const now = Date.parse(readTime);
  const summary = archivedPermissions === undefined;
  const ids = new Set(members.map((m) => m.uid));
  const attemptNames = new Set(attempts.map((d) => d.name));
  const fieldsOf = ({ fields }: Doc) => currentGrade(test, fields);
  const current = attempts
    .filter(
      (d) =>
        ids.has(d.fields.studentId?.stringValue ?? "") &&
        isCurrentAttempt(d, testDoc),
    )
    .map(fieldsOf);
  const legacy = current.some((f) => attemptIdOf(f).startsWith("legacy-"));
  const [names, historyDocs, flagDocs] = await Promise.all([
    readNames(env, root, members, readTime),
    archives ?? pageHistory(env, root, testDoc, members, current, snapshot),
    testDocuments(
      env,
      testId,
      "attemptFlags",
      { readTime },
      summary
        ? legacy
          ? {
              field: "studentId",
              ids: current.map((f) => f.studentId.stringValue!),
            }
          : { field: "attemptId", ids: current.map(attemptIdOf) }
        : undefined,
    ),
  ]);
  const history = historyDocs
    .filter((doc) => isArchivedAttempt(doc, testDoc))
    .map(fieldsOf);
  const flags = flagDocs.map((d) => d.fields);
  const students = [];
  const attemptsOf = byStudent(current);
  const historyOf = byStudent(history);
  const permissionsOf = new Map(
    slots.map((doc) => [doc.fields.studentId.stringValue, doc]),
  );
  const permissionHistoryOf = byStudent(archivedPermissions ?? []);
  const flagsOf = byStudent(flags);
  for (const member of members) {
    const attempt = attemptsOf(member.uid)[0];
    const damaged =
      !attempt && attemptNames.has(`${root}/attempts/${testId}_${member.uid}`);
    let state = damaged ? "ungraded" : "notStarted";
    let score: number | null = null;
    let total: number | null = null;

    if (attempt && validGrade(test, attempt)) {
      state = "submitted";
      score = Number(attempt.score.integerValue);
      total = Number(attempt.total.integerValue);
    } else if (attempt?.status?.stringValue === "active") {
      state = cancelled
        ? "cancelled"
        : answersClosed(test, attempt, now)
          ? "expired"
          : "active";
    } else if (attempt) {
      state = "ungraded";
    }

    const archived = historyOf(member.uid);
    const previous = summary
      ? undefined
      : archived
          .sort((a, b) =>
            (a.startedAt?.timestampValue ?? "").localeCompare(
              b.startedAt?.timestampValue ?? "",
            ),
          )
          .map((f) =>
            validGrade(test, f)
              ? `${f.score.integerValue}/${f.total.integerValue}`
              : "—",
          );
    const slot = permissionsOf.get(member.uid);
    const permission =
      slot &&
      permissionInfo(
        permissionState(slot.fields, testId, member.uid, attempt, now, test),
      );
    const permissionHistory = summary
      ? undefined
      : permissionHistoryOf(member.uid)
          .filter(
            (p) => p.permissionId.stringValue !== permission?.permissionId,
          )
          .map(permissionInfo)
          .sort((a, b) => (b.grantedAt ?? "").localeCompare(a.grantedAt ?? ""));
    const canGrant =
      !damaged &&
      member.status === "approved" &&
      permission?.status !== "available"
        ? permissionType(test, attempt, now)
        : undefined;
    const attemptId = attempt ? attemptIdOf(attempt) : undefined;
    const flag = flagsOf(member.uid).find((f) =>
      f.attemptId?.stringValue
        ? f.attemptId.stringValue === attemptId
        : attemptId?.startsWith("legacy-") &&
          f.startedAt.stringValue === attempt?.startedAt?.timestampValue,
    );
    const leaves = Number(flag?.leaves?.integerValue ?? 0);

    const released =
      state === "submitted"
        ? isReleased(test, attempt, now, allGraded)
        : undefined;
    const scores = attempt
      ? finalScores(test, attempt, released === true, archived)
      : undefined;
    const releaseUnavailable =
      snapshot.releaseUnavailable && released === false;
    students.push({
      uid: member.uid,
      attemptId,
      name: member.name ?? names.get(member.uid) ?? "Sobiq o'quvchi",
      state,
      ...(!cancelled &&
        attempt?.status?.stringValue === "active" && {
          timeRevision: timeRevision(attempt),
        }),
      ...(!cancelled &&
        attempt?.needsGradeReview?.booleanValue && {
          needsGradeReview: true,
        }),
      score,
      total,
      released,
      ...(releaseUnavailable && { releaseUnavailable }),
      finalResult: scores?.finalResult ?? null,
      finalUnavailable: releaseUnavailable || scores?.finalUnavailable,
      historyCount: snapshot.numbered
        ? Number(attempt?.attemptNumber?.integerValue ?? 0)
        : archived.length + (attempt ? 1 : 0),
      previous,
      ...(summary && slot && permission
        ? permissionSummary(slot, permission)
        : { permission }),
      permissionHistory,
      canGrant,
      leaves,
      exits: Number(flag?.exits?.integerValue ?? 0),
      removed: member.status === "removed",
    });
  }

  return students;
}
