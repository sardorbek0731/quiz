import type { Env } from "./auth";
import type { ServiceEnv } from "./google";
import { historyAttemptId, readAttemptId, staleAttempt } from "./attemptId";
import { finalScores, studentScores } from "./finalScore";
import {
  currentGrade,
  historyGradeFields,
  historyPageOf,
  historyPageSize,
  scorePolicyOf,
  validGrade,
  versionOf,
  hasGrade,
  type GradeDoc as Doc,
  type GradeFields as Fields,
} from "./grades";
import {
  isReleased,
  pendingRelease,
  readyAt,
  resultWait,
} from "./resultRelease";
import { studentResult } from "./studentResult";
import { snapshotTime } from "./releaseRounds";
import { answersClosed, attemptTimingFields, finalizing } from "./timing";
import {
  historyStore,
  restoreCancellationTime,
  type HistoryStore,
} from "./historyStore";
import { reviewAttempt } from "./reviewAttempt";
import { releaseHistory, resultHistory } from "./resultHistory";
import { availableAnalysis } from "./analysisPolicy";

const missing = () =>
  Response.json({ error: "Urinish topilmadi" }, { status: 404 });
const summary = [
  ...historyGradeFields,
  "previousAttemptId",
  "submittedAt",
  "gradedAt",
  "resultsRound",
  "initialKeyVersion",
  "releaseClose",
  "finishReason",
];
const numberOf = (doc: Doc) => Number(doc.fields.attemptNumber?.integerValue);
const archiveId = (doc: Doc) => doc.name.split("/").pop()!;

function timingDetails(f: Fields) {
  const startedAt = f.startedAt?.timestampValue;
  const submittedAt = f.submittedAt?.timestampValue;
  const elapsed = Date.parse(submittedAt ?? "") - Date.parse(startedAt ?? "");
  const reason = f.finishReason?.stringValue;
  return {
    startedAt,
    submittedAt,
    elapsedMs: elapsed >= 0 ? elapsed : null,
    finishReason: reason === "manual" || reason === "expired" ? reason : null,
  };
}

async function historyVisibility(
  env: Env & ServiceEnv,
  store: HistoryStore,
  test: Fields,
  current: Doc | undefined,
  now: number,
  opening: boolean,
) {
  if (!current || !hasGrade(currentGrade(test, current.fields))) return false;
  if (isReleased(test, current.fields, now, false)) return true;
  if (!isReleased(test, current.fields, now, true)) return false;
  if (!store.readTime) return null;
  // Birinchi ochishda guruhni resultWait e’lon tranzaksiyasida tekshiradi.
  if (opening) return "confirm" as const;
  try {
    return await readyAt(env, store.testId, test, store.readTime);
  } catch {
    // Yangi davrni tasdiqlab bo‘lmadi. Eski ochiq baholar saqlanadi.
    return null;
  }
}

// Eski testlarda raqam yo‘q. Avval saqlangan bog‘lanish, keyin vaqtga tayanamiz.
// Bir xil yoki noma’lum vaqtdan tartib raqamini taxmin qilmaymiz.
function legacyRows(docs: Doc[], current?: Doc) {
  const remaining = new Map(docs.map((doc) => [historyAttemptId(doc), doc]));
  const ordered: Doc[] = [];
  let next = current?.fields.previousAttemptId?.stringValue;
  while (next && remaining.has(next)) {
    const doc = remaining.get(next)!;
    ordered.push(doc);
    remaining.delete(next);
    next = doc.fields.previousAttemptId?.stringValue;
  }
  const start = (doc: Doc) =>
    Date.parse(doc.fields.startedAt?.timestampValue ?? "");
  const older = [...remaining.values()].sort(
    (a, b) => (start(b) || 0) - (start(a) || 0) || a.name.localeCompare(b.name),
  );
  const known = older.every(
    (doc, i) =>
      Number.isFinite(start(doc)) && (!i || start(older[i - 1]) !== start(doc)),
  );
  return [...ordered, ...older].map((doc, i) => ({
    doc,
    number: known || i < ordered.length ? docs.length - i : null,
  }));
}

async function loadPage(
  store: HistoryStore,
  test: Fields,
  current: Doc | undefined,
  requested?: number,
) {
  const size = Number(test.historyPageSize?.integerValue);
  const numbered =
    current &&
    Number.isSafeInteger(numberOf(current)) &&
    numberOf(current) > 0 &&
    Number.isSafeInteger(size) &&
    size > 0;
  if (!numbered) {
    const docs = await store.query("attemptHistory", {}, summary);
    const rows = legacyRows(docs, current);
    const count = rows.length + Number(!!current);
    const first = Math.max(0, historyPageOf(count, historyPageSize));
    const page = requested ?? first;
    if (page < 0 || (requested !== undefined && page >= first)) return;
    const start = Math.max(0, rows.length - (page + 1) * historyPageSize);
    return {
      count,
      page,
      rows: rows.slice(start, rows.length - page * historyPageSize),
      all: docs,
    };
  }
  const count = numberOf(current);
  const first = historyPageOf(count, size);
  const page = requested ?? first;
  if (page < 0 || (requested !== undefined && page >= first)) return;
  const expected = Math.min(size, count - 1 - page * size);
  const docs = expected
    ? await store.query(
        "attemptHistory",
        { historyPage: String(page) },
        summary,
        size + 1,
      )
    : [];
  docs.sort((a, b) => numberOf(b) - numberOf(a));
  if (
    docs.length !== expected ||
    docs.some((doc, i) => numberOf(doc) !== page * size + expected - i)
  )
    return;
  return {
    count,
    page,
    rows: docs.map((doc) => ({ doc, number: numberOf(doc) })),
    all: first === 0 ? docs : undefined,
  };
}

export async function attemptHistory(
  request: Request,
  env: Env & ServiceEnv,
  role: "teacher" | "student",
  uid: string,
  allowConfirm = true,
): Promise<Response> {
  const params = new URL(request.url).searchParams;
  const teacher = role === "teacher";
  const testId = params.get("testId") ?? "";
  const releases =
    teacher && request.method === "GET" && params.get("releases") === "1";
  const events = params.get("events") === "1";
  const studentId =
    teacher && !releases ? (params.get("studentId") ?? "") : uid;
  const selected = request.headers.get("X-Attempt-Id");
  const opening =
    request.method === "POST" &&
    params.get("confirmRelease") === "1" &&
    !!selected &&
    !["cursor", "revision", "detail", "archiveId"].some((p) => params.has(p));
  if (
    (events &&
      (request.method !== "GET" || !selected || !params.has("revision"))) ||
    (params.has("releases") && !releases) ||
    (request.method !== "GET" && !opening) ||
    !/^[0-9a-f-]{36}$/.test(testId) ||
    !/^[A-Za-z0-9]{1,128}$/.test(studentId)
  )
    return missing();
  if (
    !teacher &&
    (params.has("studentId") || params.has("detail") || params.has("archiveId"))
  )
    return missing();
  const store = await historyStore(env, testId, studentId);
  const { testDoc, currentPath } = store;
  if (!testDoc) return missing();
  const test = testDoc.fields;
  const cancelled = test.status?.stringValue === "cancelled";
  if (teacher) {
    if (
      test.teacherId?.stringValue !== uid ||
      test.status?.stringValue === "draft"
    )
      return missing();
    try {
      await restoreCancellationTime(env, testId, test, store.readTime);
    } catch {
      return Response.json(
        {
          error:
            "Bekor qilish vaqtini tekshirib bo‘lmadi. Qayta urinib ko‘ring.",
        },
        { status: 503 },
      );
    }
    if (releases) return releaseHistory(store, params);
  } else {
    if (test.status?.stringValue !== "published") return missing();
    const path = `groups/${test.groupId.stringValue}/members/${uid}`;
    const membership = await store.readOne(path, ["status"]);
    if (membership?.fields.status?.stringValue !== "approved") return missing();
  }
  const current = await store.readOne(currentPath, [
    ...summary,
    ...attemptTimingFields.filter((field) => !summary.includes(field)),
  ]);
  if (
    current &&
    (!store.belongs(current.fields) || !readAttemptId(current.fields))
  )
    return missing();
  if (
    selected &&
    !params.has("detail") &&
    selected !== (current ? readAttemptId(current.fields) : "none")
  )
    return staleAttempt();
  const now = snapshotTime(store.readTime);
  let visibility = await historyVisibility(
    env,
    store,
    test,
    current,
    now,
    opening,
  );
  // GET faqat o‘qiydi. Birinchi sahifani ochishda yangi davrni qayd etib,
  // sahifalash va yakuniy ball uchun bitta yangi nusxa olamiz.
  if (visibility === "confirm" && current) {
    const wait = allowConfirm
      ? await resultWait(
          env,
          testId,
          testDoc,
          { name: current.name, fields: currentGrade(test, current.fields) },
          now,
          false,
        )
      : "retry";
    if (!wait) return attemptHistory(request, env, role, uid, false);
    visibility = wait === "retry" ? null : false;
  }
  const released = visibility === true;
  const revision = [
    testId,
    studentId,
    testDoc.updateTime,
    current?.updateTime ?? "none",
    visibility === null ? "retry" : Number(released),
  ].join("|");
  if (params.has("revision") && params.get("revision") !== revision)
    return staleAttempt();
  if (teacher && params.has("detail"))
    return reviewAttempt(request, store, test);
  const cursor = params.get("cursor");
  if (cursor !== null && (!params.has("revision") || !/^\d{1,9}$/.test(cursor)))
    return staleAttempt();
  const loaded = await loadPage(
    store,
    test,
    current,
    cursor === null ? undefined : Number(cursor),
  );
  if (!loaded || loaded.rows.some(({ doc }) => !store.belongs(doc.fields)))
    return staleAttempt();
  const { count, page, rows, all } = loaded;
  if (!count) return missing();
  if (cursor === null && current) rows.unshift({ doc: current, number: count });
  if (events) {
    if (visibility === null)
      return Response.json(
        { error: "E’lon holatini tekshirib bo‘lmadi. Tarixni yangilang." },
        { status: 503 },
      );
    return resultHistory(store, rows, current, released, page, teacher);
  }
  const items = rows.map(({ doc, number }) => {
    const archived = doc !== current;
    const f = currentGrade(test, doc.fields);
    const attemptId = archived ? historyAttemptId(doc) : readAttemptId(f)!;
    const visible = archived ? f.releasedAtArchive?.booleanValue : released;
    const graded = validGrade(test, f);
    let state;
    if (!teacher && !archived && finalizing(test, f, now)) state = "finalizing";
    else if (!archived && f.status?.stringValue === "active")
      state = cancelled
        ? "cancelled"
        : answersClosed(test, f, now)
          ? "expired"
          : "active";
    else if (!graded) state = "ungraded";
    else if (visible) state = "released";
    else if (!archived && visibility === null) state = "unavailable";
    else if (!archived) state = cancelled ? "unreleased" : "pending";
    else state = visible === false ? "unreleased" : "unknown";
    // O‘quvchi uchun faqat ochiq maydonlarni ajratamiz. Ichki hujjat tarqatilmaydi.
    const show = graded && (teacher || visible === true);
    return {
      attemptId,
      number,
      state,
      score: show ? Number(f.score.integerValue) : null,
      ...(!teacher && show && { analysis: availableAnalysis(test) }),
      ...(show && { total: Number(f.total.integerValue) }),
      ...(teacher && {
        ...(archived && { archiveId: archiveId(doc) }),
        ...timingDetails(f),
        canReview: f.status?.stringValue === "submitted",
      }),
    };
  });
  let scores;
  if (cursor === null && current) {
    scores = all
      ? finalScores(
          test,
          current.fields,
          released,
          all.map((doc) => doc.fields),
        )
      : await studentScores(
          env,
          store.root,
          test,
          current.fields,
          released,
          undefined,
          store.readTime,
        );
  }
  const final = scores?.finalResult;
  // Faqat natija oynasidan ochilgan birinchi sahifa uchun. Shu nusxadagi
  // e’lon va hisobni qayta ishlatamiz, arxivni ikkinchi marta o‘qimaymiz.
  let result;
  if (
    !teacher &&
    opening &&
    params.get("withResult") === "1" &&
    current &&
    scores
  ) {
    const submitted = currentGrade(test, current.fields);
    if (!validGrade(test, submitted))
      return Response.json(
        { error: "Natijani hozir tekshirib bo‘lmadi. Qayta urinib ko‘ring." },
        { status: 503 },
      );
    result = studentResult(
      testId,
      test,
      submitted,
      scores,
      released
        ? undefined
        : visibility === null
          ? "retry"
          : pendingRelease(test, now),
    );
  }
  return Response.json(
    {
      result,
      ...(!teacher &&
        cursor === null &&
        current &&
        visibility !== null &&
        final && {
          receipt: {
            resultId: released
              ? readAttemptId(current.fields)
              : current.fields.previousReleasedId?.stringValue,
            version: versionOf(test),
          },
        }),
      items,
      count,
      ...(cancelled && { cancelled }),
      revision,
      nextCursor: page > 0 ? String(page - 1) : null,
      ...(cursor === null && {
        scorePolicy: scorePolicyOf(test),
        ...(!teacher && { finalAttemptNumber: final?.attemptNumber }),
        finalResult: final
          ? {
              attemptId: final.attemptId,
              score: final.score,
              total: final.total,
            }
          : null,
        finalUnavailable:
          (visibility === null && (teacher || !final)) ||
          scores?.finalUnavailable,
      }),
    },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}
