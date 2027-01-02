import type { Env } from "./auth";
import type { ServiceEnv } from "./google";
import type { GradeDoc, GradeFields } from "./grades";
import type { ReadScope } from "./groups";
import { validTime } from "./draft";
import { isCurrentAttempt, attemptIdOf } from "./attemptId";
import { activeAttempts } from "./testState";
import {
  attemptDeadline,
  entryWindow,
  reopeningFields,
  timingMode,
} from "./timing";
import { exposureError, readUsageDocs } from "./questionUsage";
import { pageKey, signText } from "./pageToken";
import { preserveRound, retryRelease } from "./resultRelease";
import { releaseStats, type Release } from "./releaseRounds";

type ScheduleAction = "extend" | "shorten" | "reopen";
export type ScheduleRequest = {
  preview?: unknown;
  revision?: unknown;
  window?: unknown;
  closesAt?: unknown;
  confirmation?: unknown;
};

const fail = (error: string, status = 400) =>
  Response.json({ error }, { status });
export const scheduleChanged = () =>
  fail(
    "Jadval yoki test holati o‘zgardi. Yangi holatni tekshirib, amalni qayta tanlang.",
    409,
  );

export async function reviewSchedule(
  env: Env & ServiceEnv,
  test: GradeDoc,
  action: ScheduleAction,
  body: ScheduleRequest,
  scope: ReadScope,
  readTime: string,
) {
  const f = test.fields;
  const state = entryWindow(f, Date.parse(readTime));
  const reopening = state === "closed" || state === "unopened";
  const window = reopening ? "closed" : state;
  if (
    !test.updateTime ||
    body.revision !== test.updateTime ||
    state === "invalid" ||
    body.window !== window ||
    reopening !== (action === "reopen") ||
    (body.preview !== true && !body.confirmation)
  )
    return scheduleChanged();
  if (typeof body.closesAt !== "string" || !validTime(body.closesAt))
    return fail("Yopilish vaqti noto‘g‘ri.");
  const next = Date.parse(body.closesAt);
  const previous = Date.parse(f.closesAt.timestampValue!);
  const opens = Date.parse(f.opensAt.timestampValue!);
  const duration = Number(f.duration?.integerValue);
  const fixed = timingMode(f) === "fixed";
  if (!Number.isSafeInteger(duration) || duration <= 0)
    return fail("Test davomiyligini tekshirib bo‘lmadi.", 409);
  if (
    next <= Math.max(opens, Date.now()) ||
    !validTime(new Date(next).toISOString())
  )
    return fail("Yangi vaqt hozirgi va ochilish vaqtidan keyin bo‘lsin.");
  if (next === previous) return fail("Yopilish vaqti o‘zgarmadi.");
  const shortening = next < previous;
  if ((action === "shorten") !== shortening)
    return fail("Tanlangan vaqt amalga mos emas.");
  if (fixed && next - opens < duration * 60_000)
    return fail("Qat’iy rejimda jadval test davomiyligidan qisqa bo‘lmasin.");

  const id = test.name.split("/").pop()!;
  const teacher = f.teacherId.stringValue!;
  const group = "groups/" + f.groupId.stringValue;
  const closesAt = { timestampValue: new Date(next).toISOString() };
  const changed = { ...f, closesAt };
  const [groups, rows, key] = await Promise.all([
    readUsageDocs(env, [group], ["name", "teacherId", "archived"], scope),
    fixed && state === "open" ? activeAttempts(env, [id], scope) : [],
    pageKey(env, "test-schedule", [teacher, id, test.updateTime]),
  ]);
  const g = groups.get(group);
  if (g?.teacherId?.stringValue !== teacher)
    return fail("Guruhni tekshirib bo‘lmadi.", 409);
  if (g.archived?.booleanValue)
    return fail("Jadvalni o‘zgartirish uchun guruhni tiklang.", 409);
  const now = Date.now();
  // O‘zgarmaydigan shaxsiy muddatlar va javoblar tasdiqqa ta’sir qilmaydi.
  const affected: [string, string, number, number][] = [];
  for (const { document } of rows) {
    if (!document) continue;
    if (!isCurrentAttempt(document, test))
      return fail("Urinish egasini tekshirib bo‘lmadi.", 409);
    const a = document.fields;
    const before = attemptDeadline(f, a);
    const after = attemptDeadline(changed, a);
    if (!Number.isFinite(before) || !Number.isFinite(after))
      return fail("Urinish muddatini tekshirib bo‘lmadi.", 409);
    if (before > now && before !== after)
      affected.push([a.studentId.stringValue!, attemptIdOf(a), before, after]);
  }
  affected.sort(([a], [b]) => a.localeCompare(b));
  const upcoming = now < opens;
  const details = {
    action,
    window,
    title: f.title.stringValue,
    groupId: f.groupId.stringValue,
    groupName: g.name?.stringValue,
    opensAt: f.opensAt.timestampValue,
    previousClose: f.closesAt.timestampValue,
    closesAt: closesAt.timestampValue,
    fixed,
    upcoming,
    affected: affected.length,
  };
  const confirmation = await signText(key, JSON.stringify([details, affected]));
  // Yozuv bazaga yetguncha kirish oynasi yoki yangi muddat tugashi mumkin.
  const validUntil = Math.min(
    next,
    upcoming ? opens : Infinity,
    reopening ? Infinity : previous,
  );
  if (now >= validUntil || state !== entryWindow(f, now))
    return scheduleChanged();
  if (body.preview === true)
    return Response.json(
      { ...details, confirmation },
      {
        headers: { "Cache-Control": "private, no-store" },
      },
    );
  if (!("transaction" in scope) || body.confirmation !== confirmation)
    return scheduleChanged();

  const validBefore = { timestampValue: new Date(validUntil).toISOString() };
  const fields: GradeFields = {
    closesAt,
    scheduleBoundary: {
      mapValue: { fields: { closesAt: f.closesAt, validBefore } },
    },
  };
  let release: Release | undefined;
  if (reopening) {
    const blocked = await exposureError(env, test, scope.transaction);
    if (blocked) return blocked;
    const stats = releaseStats(f);
    const eligible = await preserveRound(
      env,
      id,
      f,
      scope.transaction,
      stats.include,
    );
    if (eligible === "retry") return fail(retryRelease, 503);
    Object.assign(fields, reopeningFields(f, f.closesAt));
    if (eligible) release = { cause: "reopen", stats: stats.data };
  }
  if (Date.now() >= validUntil) return scheduleChanged();
  const audit: GradeFields = {
    previousClose: f.closesAt,
    closesAt,
    validBefore,
    affected: { integerValue: String(affected.length) },
  };
  return {
    fields,
    audit,
    release,
    validUntil,
    scanAt: action === "shorten" && fixed ? next : undefined,
  };
}
