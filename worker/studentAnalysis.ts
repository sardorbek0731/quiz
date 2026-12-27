import type { Env } from "./auth";
import type { ServiceEnv } from "./google";
import { isId } from "./draft";
import { readAttemptId, staleAttempt } from "./attemptId";
import { historyStore } from "./historyStore";
import { availableAnalysis } from "./analysisPolicy";
import { currentGrade, versionOf } from "./grades";
import { hasGrade } from "./manualResults";
import { isReleased } from "./resultRelease";
import { reviewAnswers } from "./studentAnswers";

const missing = () =>
  Response.json({ error: "Urinish tahlili mavjud emas." }, { status: 404 });
const invalid = () =>
  Response.json(
    { error: "Tahlilni tekshirib bo‘lmadi. Natijani yangilang." },
    { status: 409 },
  );

export async function studentAnalysis(
  request: Request,
  env: Env & ServiceEnv,
  uid: string,
) {
  const params = new URL(request.url).searchParams;
  const testId = params.get("testId") ?? "";
  const attemptId = request.headers.get("X-Attempt-Id");
  if (
    request.method !== "GET" ||
    !isId(testId) ||
    params.has("studentId") ||
    params.has("archiveId") ||
    !attemptId ||
    !/^[\w-]{1,250}$/.test(attemptId)
  )
    return missing();
  const store = await historyStore(env, testId, uid);
  const test = store.testDoc?.fields;
  if (!test) return missing();
  const analysis = availableAnalysis(test);
  if (!analysis) return missing();
  const member = `groups/${test.groupId.stringValue}/members/${uid}`;
  const auth = await store.read(
    [member, store.currentPath],
    ["status", "attemptId", "startedAt", "testId", "studentId", "teacherId"],
  );
  const current = auth(store.currentPath)?.fields;
  if (
    auth(member)?.fields.status?.stringValue !== "approved" ||
    !current ||
    current.status?.stringValue !== "submitted" ||
    !readAttemptId(current) ||
    !store.belongs(current)
  )
    return missing();
  const archived = readAttemptId(current) !== attemptId;
  const path = archived ? "attemptHistory/" + attemptId : store.currentPath;
  const doc = await store.readOne(path);
  if (
    !doc ||
    !store.belongs(doc.fields) ||
    readAttemptId(doc.fields) !== attemptId
  )
    return missing();
  const sheet = currentGrade(test, doc.fields);
  // Ochish tranzaksiyasi barcha urinishlar baholanganini kafolatlaydi.
  // Keyin yangi urinishga ruxsat yo‘q. Arxivning e’lon belgisi mustaqil.
  const visible = archived
    ? sheet.releasedAtArchive?.booleanValue === true
    : isReleased(test, sheet, Date.now(), true);
  if (!visible || !hasGrade(sheet)) return missing();
  if (params.get("version") !== String(analysis.version)) return staleAttempt();
  if (versionOf(sheet) !== analysis.version) return invalid();
  const content = "testContent/" + testId,
    key = "testKeys/" + testId;
  const get = await store.read([content, key]);
  const keys = get(key)?.fields;
  if (
    !keys ||
    Number(keys.keyVersion?.integerValue) !== analysis.version ||
    keys.gradeSet?.stringValue !== test.gradeSet?.stringValue
  )
    return invalid();
  const answers = reviewAnswers(get(content)?.fields, keys, sheet);
  if (
    !answers ||
    answers.length !== Number(sheet.total.integerValue) ||
    new Set(answers.map((a) => a.id)).size !== answers.length ||
    answers.filter((a) => a.state === "correct").length !==
      Number(sheet.score.integerValue)
  )
    return invalid();

  // Xatolar rejimida variantlar, tanlovlar va kalitni brauzerga yubormaymiz.
  const questions = answers
    .map((answer, i) => ({
      number: i + 1,
      text: answer.text,
      state: answer.state,
      ...(analysis.mode === "full" && {
        options: answer.options.map((option) => ({
          text: option.text,
          chosen: answer.chosen.includes(option.id),
          correct: answer.correct.includes(option.id),
        })),
      }),
    }))
    .filter((q) => analysis.mode === "full" || q.state !== "correct");
  return Response.json(
    { attemptId, ...analysis, questions },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}
