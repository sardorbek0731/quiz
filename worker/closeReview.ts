import { studentIdentity } from "./studentProfiles";
import type { Env } from "./auth";
import type { ServiceEnv } from "./google";
import type { GradeDoc, GradeFields } from "./grades";
import type { ReadScope } from "./groups";
import { isCurrentAttempt, attemptIdOf } from "./attemptId";
import { activeAttempts } from "./testState";
import {
  attemptDeadline,
  personalTime,
  entryWindow,
  timingMode,
  workClosures,
} from "./timing";
import { readUsageDocs } from "./questionUsage";
import { pageKey, signText } from "./pageToken";

export type CloseRequest = {
  preview?: unknown;
  revision?: unknown;
  mode?: unknown;
  confirmation?: unknown;
};

const conflict = (error: string) => Response.json({ error }, { status: 409 });
const changed = () =>
  conflict("Test yoki faol urinishlar o‘zgardi. Holatni qayta tekshiring.");

export async function reviewClose(
  env: Env & ServiceEnv,
  test: GradeDoc,
  body: CloseRequest,
  scope: ReadScope,
) {
  const f = test.fields;
  const now = Date.now();
  const state = entryWindow(f, now);
  if (state === "scheduled")
    return conflict("Test hali ochilmagan. Uni oldindan yopib bo‘lmaydi.");
  if (
    (state !== "closed" && state !== "open") ||
    now <= Date.parse(f.opensAt.timestampValue!)
  )
    return conflict("Yopilish vaqti ochilish vaqtidan keyin bo‘lishi kerak.");
  if (!test.updateTime || body.revision !== test.updateTime) return changed();
  if (
    body.preview !== true &&
    ((body.mode !== "entry" && body.mode !== "finish") || !body.confirmation)
  )
    return changed();

  const id = test.name.split("/").pop()!;
  const teacher = f.teacherId.stringValue!;
  const rows = await activeAttempts(env, [id], scope);
  const active: {
    uid: string;
    attemptId: string;
    deadline: number;
    reason: NonNullable<ReturnType<typeof personalTime>> | "ordinary";
  }[] = [];
  for (const { document } of rows) {
    if (!document) continue;
    if (!isCurrentAttempt(document, test))
      return conflict("Urinish egasini tekshirib bo‘lmadi.");
    const a = document.fields;
    const deadline = attemptDeadline(f, a);
    if (!Number.isFinite(deadline))
      return conflict("Urinish muddatini tekshirib bo‘lmadi.");
    if (deadline <= now) continue;
    active.push({
      uid: a.studentId.stringValue!,
      attemptId: attemptIdOf(a),
      deadline,
      reason: personalTime(f, a) ?? "ordinary",
    });
  }
  active.sort((a, b) => a.uid.localeCompare(b.uid));
  const ordinary = active.filter((a) => a.reason === "ordinary").length;
  if (state === "closed" && !ordinary)
    return conflict(
      "Kirish allaqachon yopilgan. Yakunlanadigan oddiy urinish yo‘q.",
    );

  const group = "groups/" + f.groupId.stringValue;
  const member = (uid: string) => group + "/members/" + uid;
  const profile = (uid: string) => "users/" + uid;
  const docs = await readUsageDocs(
    env,
    [group, ...active.flatMap((a) => [member(a.uid), profile(a.uid)])],
    ["name", "teacherId", "status", "role", "login"],
    scope,
  );
  const g = docs.get(group);
  if (g?.teacherId?.stringValue !== teacher)
    return conflict("Guruhni tekshirib bo‘lmadi.");
  const details = {
    title: f.title.stringValue,
    groupName: g.name.stringValue,
    groupId: f.groupId.stringValue,
    open: state === "open",
    results: f.results?.stringValue ?? "afterClose",
    ordinary,
    students: active.map(({ uid, deadline, reason }) => ({
      uid,
      deadline,
      reason,
      name:
        docs.get(member(uid))?.status?.stringValue === "approved"
          ? (studentIdentity(docs.get(profile(uid)))?.name ?? uid)
          : uid,
    })),
  };

  // Javob saqlansa urinish egasi va muddati o‘zgarmaydi.
  // Tasdiqni bekor qilish uchun faqat qarorga tegishli ma’lumotlar kerak.
  const key = await pageKey(env, "test-close", [teacher, id, test.updateTime]);
  const sign = (mode: string) =>
    signText(
      key,
      JSON.stringify([mode, details, active.map((a) => a.attemptId)]),
    );
  const entry = details.open ? await sign("entry") : undefined;
  const finish = ordinary ? await sign("finish") : undefined;
  const at = Date.now();
  if (entryWindow(f, at) !== state || active.some((a) => a.deadline <= at))
    return changed();

  if (body.preview === true)
    return Response.json(
      { ...details, entry, finish },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  const stopping = body.mode === "finish";
  const expected = stopping ? finish : entry;
  if (!("transaction" in scope) || !expected || body.confirmation !== expected)
    return changed();

  const time = { timestampValue: new Date(at).toISOString() };
  const fields: GradeFields = {};
  if (details.open) fields.closesAt = time;
  const fixed = details.open && timingMode(f) === "fixed";
  if (fixed || stopping) {
    const decision: GradeFields = { at: time };
    if (fixed) {
      decision.scheduledUntil = f.closesAt;
      if (f.closedThrough) decision.since = f.closedThrough;
    }
    if (stopping) decision.finish = { booleanValue: true };
    fields.workClosures = {
      arrayValue: {
        values: [...workClosures(f), { mapValue: { fields: decision } }],
      },
    };
  }
  const audit: GradeFields = {
    closeMode: { stringValue: stopping ? "finish" : "entry" },
    stopped: { integerValue: String(stopping ? ordinary : 0) },
    continuing: {
      integerValue: String(active.length - (stopping ? ordinary : 0)),
    },
    at: time,
  };
  return { fields, audit, scanAt: stopping ? at : undefined };
}
