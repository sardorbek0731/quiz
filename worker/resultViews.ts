import type { Env } from "./auth";
import type { ServiceEnv } from "./google";
import { isId } from "./draft";
import { firestore, firestoreRows } from "./groups";
import { orderedStudentRows, memberPath } from "./members";
import { availableAnalysis } from "./analysisPolicy";
import { belongsTo, readAttemptId, staleAttempt } from "./attemptId";
import {
  currentGrade,
  integer,
  scorePolicyOf,
  validGrade,
  versionOf,
  type GradeFields as Fields,
  type GradeDoc as Doc,
} from "./grades";
import { finalScores, gradeDetails, releasedHistory } from "./finalScore";
import { effectiveTest, snapshotTime } from "./releaseRounds";
import { isReleased, readyAt, resultWait } from "./resultRelease";

type Database = Env & ServiceEnv;
const path = (id: string, uid: string) => "resultViews/" + id + "_" + uid;
const missing = () =>
  Response.json({ error: "Natija topilmadi" }, { status: 404 });
const failed = () =>
  Response.json({ error: "Ko‘rilganlikni saqlab bo‘lmadi." }, { status: 503 });

function changed(sheet: Fields, view?: Fields) {
  const version =
    readAttemptId(sheet) === view?.resultId?.stringValue
      ? integer(view?.version)
      : integer(view?.historyVersion);
  return (gradeDetails(sheet).correction?.version ?? 0) > (version || 1);
}

// Faqat qayta topshirilgan testlarda shu o‘quvchining ochiq arxivi kerak.
// Oxirgi ball qoidasida qayta baholash bo‘lmasa arxivni o‘qimaymiz.
async function archiveSummary(
  env: Database,
  root: string,
  test: Fields,
  grade: Fields,
  visible: boolean,
  view: Fields | undefined,
  readTime?: string,
) {
  const resultId = visible
    ? readAttemptId(grade)
    : grade.previousReleasedId?.stringValue;
  const unchecked = versionOf(test) > (integer(view?.historyVersion) || 1);
  const same =
    view?.resultId?.stringValue === resultId &&
    integer(view?.version) === versionOf(test);
  if (
    !grade.previousReleasedId ||
    (visible && !unchecked && (same || scorePolicyOf(test) === "latest"))
  ) {
    return {
      finalId: same ? view?.finalId?.stringValue : resultId,
      unseen: false,
    };
  }
  const rows = await releasedHistory(
    env,
    root,
    test,
    grade,
    undefined,
    readTime,
    unchecked,
  );
  const { finalResult } = finalScores(test, grade, visible, rows);
  const unseen = rows.some((row) => {
    const sheet = currentGrade(test, row);
    return (
      belongsTo(
        sheet,
        grade.testId.stringValue!,
        grade.studentId.stringValue!,
        test.teacherId?.stringValue,
      ) &&
      sheet.releasedAtArchive?.booleanValue &&
      validGrade(test, sheet) &&
      changed(sheet, view)
    );
  });
  return { finalId: finalResult?.attemptId, unseen };
}

export async function resultNotices(
  env: Database,
  root: string,
  uid: string,
  id: string,
  test: Fields,
  attempt: Fields,
  view: Fields | undefined,
  readTime: string,
  confirmRevision?: string,
) {
  if (!belongsTo(attempt, id, uid, test.teacherId?.stringValue)) return [];
  const grade = currentGrade(test, attempt);
  const now = snapshotTime(readTime);
  let visible = validGrade(test, grade) && isReleased(test, grade, now, false);
  if (
    !visible &&
    validGrade(test, grade) &&
    isReleased(test, grade, now, true)
  ) {
    // Panel ochilganda tayyor afterAll davrini bir marta qayd etamiz.
    // GET faqat o‘qiydi. Faol urinishlarga tegmaymiz.
    if (confirmRevision) {
      const wait = await resultWait(
        env,
        id,
        {
          name: root + "/tests/" + id,
          fields: test,
          updateTime: confirmRevision,
        },
        { name: root + "/attempts/" + id + "_" + uid, fields: grade },
        now,
        false,
      );
      if (wait === "retry") throw new Error("E’lon tasdiqlanmadi");
      visible = !wait;
    } else visible = await readyAt(env, id, test, readTime);
  }
  const resultId = visible
    ? readAttemptId(grade)
    : grade.previousReleasedId?.stringValue;
  if (!resultId) return [];
  const { finalId, unseen } =
    visible && !view?.resultId && versionOf(test) === 1
      ? { finalId: undefined, unseen: false }
      : await archiveSummary(env, root, test, grade, visible, view, readTime);
  if (!visible && !finalId) return [];
  const notices: string[] = [];
  if (resultId !== view?.resultId?.stringValue) notices.push("result");
  if (visible && changed(grade, view)) notices.push("grade");
  if (unseen) notices.push("history");
  if (
    finalId &&
    view?.finalId?.stringValue &&
    finalId !== view.finalId.stringValue
  )
    notices.push("source");
  if (
    availableAnalysis(test) &&
    view?.analysisOpenedAt?.timestampValue !==
      test.analysisOpenedAt.timestampValue
  )
    notices.push("analysis");
  return notices;
}

// Bitta o‘quvchi va test uchun bitta yozuv. Javob kechiksa, eski oynadan
// kelgan tasdiq yangi urinishni yoki boshqa kalit versiyasini yopmaydi.
export async function recordResultView(
  request: Request,
  env: Database,
  uid: string,
) {
  const params = new URL(request.url).searchParams;
  const id = params.get("testId") ?? "";
  const selected = request.headers.get("X-Attempt-Id");
  const body = (await request.json().catch(() => null)) as {
    kind?: string;
    version?: number;
    resultId?: string;
  } | null;
  const kind = body?.kind;
  if (
    !isId(id) ||
    params.has("studentId") ||
    !selected ||
    !/^[-\w]{1,250}$/.test(selected) ||
    !body ||
    !(kind === "result" || kind === "analysis" || kind === "history")
  )
    return missing();
  const root =
    "projects/" +
    env.VITE_FIREBASE_PROJECT_ID +
    "/databases/(default)/documents";
  const name = root + "/" + path(id, uid);
  const docs = [
    root + "/tests/" + id,
    root + "/attempts/" + id + "_" + uid,
    name,
  ];
  type Row = {
    transaction?: string;
    found?: Doc;
    missing?: string;
    readTime?: string;
  };
  for (let retry = 0; retry < 2; retry++) {
    const rows = await firestoreRows<Row>(
      await firestore(env, "batchGet", {
        documents: docs,
        newTransaction: { readWrite: {} },
      }),
    );
    const transaction = rows[0]?.transaction;
    if (!transaction) return failed();
    let committed = false;
    try {
      const read = orderedStudentRows(docs, rows);
      if (!read) return failed();
      const test = effectiveTest(read[0].found);
      const current = read[1].found?.fields;
      const saved = read[2].found?.fields;
      if (
        !test ||
        test.fields.status?.stringValue !== "published" ||
        !current ||
        !belongsTo(current, id, uid, test.fields.teacherId?.stringValue)
      )
        return missing();
      const fields = test.fields;
      const currentId = readAttemptId(current);
      const archivedAnalysis = kind === "analysis" && selected !== currentId;
      const required = [memberPath(test, uid)];
      if (archivedAnalysis) required.push(root + "/attemptHistory/" + selected);
      const extra = orderedStudentRows(
        required,
        await firestoreRows<Row>(
          await firestore(env, "batchGet", {
            transaction,
            documents: required,
          }),
        ),
      );
      if (!extra) return failed();
      if (
        extra[0].found?.fields.status?.stringValue !== "approved" ||
        !currentId
      )
        return missing();
      const version = versionOf(fields);
      if (
        body.version !== version ||
        (!archivedAnalysis && selected !== currentId)
      )
        return staleAttempt();
      const grade = currentGrade(fields, current);
      const visible =
        validGrade(fields, grade) &&
        isReleased(fields, grade, snapshotTime(read[0].readTime), false);
      const at = { timestampValue: new Date(Date.now()).toISOString() };
      const update: Fields = {};
      if (kind === "analysis") {
        if (!availableAnalysis(fields)) return missing();
        if (archivedAnalysis) {
          const archive = extra[1].found?.fields;
          if (
            !archive ||
            !belongsTo(archive, id, uid, fields.teacherId.stringValue) ||
            readAttemptId(archive) !== selected ||
            !archive.releasedAtArchive?.booleanValue ||
            !validGrade(fields, currentGrade(fields, archive))
          )
            return missing();
        } else if (!visible) return missing();
        if (
          saved?.analysisOpenedAt?.timestampValue !==
          fields.analysisOpenedAt.timestampValue
        ) {
          update.analysisOpenedAt = fields.analysisOpenedAt;
          update.analysisViewedAt = at;
        }
      } else {
        const resultId = visible
          ? currentId
          : current.previousReleasedId?.stringValue;
        if (!resultId || resultId !== body.resultId) return staleAttempt();
        let historySeen = kind === "history";
        if (
          saved?.resultId?.stringValue !== resultId ||
          integer(saved?.version) !== version
        ) {
          const { finalId, unseen } = await archiveSummary(
            env,
            root,
            fields,
            grade,
            visible,
            saved,
            read[0].readTime,
          );
          if (!finalId) return failed();
          historySeen ||= !unseen;
          update.finalId = { stringValue: finalId };
          update.resultId = { stringValue: resultId };
          update.version = { integerValue: String(version) };
          update.viewedAt = at;
        }
        if (historySeen && integer(saved?.historyVersion) !== version) {
          update.historyVersion = { integerValue: String(version) };
          if (kind === "history") update.historyViewedAt = at;
        }
      }
      if (!Object.keys(update).length) return Response.json({ saved: true });
      const response = await firestore(env, "commit", {
        transaction,
        writes: [
          {
            update: { name, fields: update },
            updateMask: { fieldPaths: Object.keys(update) },
          },
        ],
      });
      committed = response.ok;
      if (committed) return Response.json({ saved: true });
      if (response.status !== 409) return failed();
    } finally {
      if (!committed) await firestore(env, "rollback", { transaction });
    }
  }
  return failed();
}
