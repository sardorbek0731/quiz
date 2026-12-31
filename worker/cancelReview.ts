import type { Env } from "./auth";
import type { ServiceEnv } from "./google";
import type { ReadScope } from "./groups";
import {
  currentGrade,
  validGrade,
  type GradeDoc,
  type GradeFields,
} from "./grades";
import { isCurrentAttempt, readAttemptId } from "./attemptId";
import { analysisLocked } from "./analysisPolicy";
import { groupKeyReady } from "./gradeReadiness";
import { testDocuments } from "./manualResults";
import { pageKey, signText } from "./pageToken";
import { permissionState } from "./permissions";
import { readUsageDocs } from "./questionUsage";
import { resultReleased, releaseStats } from "./releaseRounds";
import { isReleased } from "./resultRelease";
import { answersClosed, attemptDeadline } from "./timing";

type CancelRequest = {
  preview?: unknown;
  revision?: unknown;
  confirmation?: unknown;
  reason?: unknown;
};
const changed = () =>
  Response.json(
    {
      error:
        "Test, urinishlar yoki ruxsatlar o‘zgardi. Bekor qilish oqibatlarini qayta tekshiring.",
    },
    { status: 409 },
  );

export async function reviewCancel(
  env: Env & ServiceEnv,
  test: GradeDoc,
  body: CancelRequest,
  scope: ReadScope,
  job?: GradeDoc,
) {
  if (!test.updateTime || body.revision !== test.updateTime) return changed();
  const reason = typeof body.reason === "string" ? body.reason.trim() : "";
  if (body.preview !== true) {
    if (!("transaction" in scope) || !body.confirmation) return changed();
    if (!reason || reason.length > 500)
      return Response.json(
        {
          error:
            "Bekor qilish sababini yozing. Ko‘pi bilan 500 ta belgi kiriting.",
        },
        { status: 400 },
      );
  }
  const f = test.fields;
  const id = test.name.split("/").pop()!;
  const teacher = f.teacherId.stringValue!;
  const group = "groups/" + f.groupId.stringValue;
  const [attempts, slots, groups, key] = await Promise.all([
    testDocuments(env, id, "attempts", scope),
    testDocuments(env, id, "permissions", scope),
    readUsageDocs(env, [group], ["name", "teacherId"], scope),
    pageKey(env, "test-cancel", [teacher, id, test.updateTime]),
  ]);
  const g = groups.get(group);
  const sheets = attempts.map((doc) => ({
    sheet: currentGrade(f, doc.fields),
    owned: isCurrentAttempt(doc, test),
  }));
  const now = Date.now();
  const allGraded =
    f.results?.stringValue === "afterAll" &&
    now >= Date.parse(f.closesAt.timestampValue!) &&
    sheets.some(({ sheet }) => !resultReleased(f, sheet)) &&
    sheets.every(({ sheet, owned }) => owned && validGrade(f, sheet)) &&
    (await groupKeyReady(env, id, f, scope));

  // afterClose uchun bekor qilish vaqti yetarli. afterAll uchun esa
  // o‘sha paytda barcha baholar tayyor bo‘lganini ham saqlash kerak.
  const stats = releaseStats(f);
  const counts = {
    active: 0,
    expired: 0,
    ungraded: 0,
    released: 0,
    hidden: 0,
    permissions: 0,
  };
  const current = new Map<string, GradeFields>();
  const identities: string[] = [];
  for (const { sheet, owned } of sheets) {
    const uid = sheet.studentId?.stringValue;
    if (owned && uid) current.set(uid, sheet);
    let state: Exclude<keyof typeof counts, "permissions"> = "ungraded";
    let deadline;
    if (owned && sheet.status?.stringValue === "active") {
      deadline = attemptDeadline(f, sheet);
      state = answersClosed(f, sheet, now) ? "expired" : "active";
    } else if (owned && validGrade(f, sheet)) {
      state = isReleased(f, sheet, now, allGraded) ? "released" : "hidden";
      if (allGraded && state === "released") stats.include(sheet);
    }
    counts[state]++;
    identities.push(
      JSON.stringify([uid, readAttemptId(sheet), state, deadline]),
    );
  }
  for (const { fields, updateTime } of slots) {
    const uid = fields.studentId?.stringValue ?? "";
    const p = permissionState(fields, id, uid, current.get(uid), now);
    if (p.status.stringValue === "available") {
      counts.permissions++;
      identities.push(
        JSON.stringify([uid, p.permissionId.stringValue, updateTime]),
      );
    }
  }
  const details = {
    title: f.title.stringValue,
    groupId: f.groupId.stringValue,
    groupName:
      g?.teacherId?.stringValue === teacher ? g.name?.stringValue : undefined,
    analysisOpened: analysisLocked(f),
    regrading: job?.fields.status?.stringValue === "running",
    ...counts,
  };
  // Javob matni ham, javob saqlangan vaqt ham qarorga ta’sir qilmaydi.
  const confirmation = await signText(
    key,
    JSON.stringify([details, identities.sort()]),
  );
  if (body.preview === true)
    return Response.json(
      { ...details, confirmation },
      {
        headers: { "Cache-Control": "private, no-store" },
      },
    );
  if (body.confirmation !== confirmation) return changed();

  const at = { timestampValue: new Date(now).toISOString() };
  const fields: GradeFields = {
    status: { stringValue: "cancelled" },
    cancelledAt: at,
    cancelledBy: f.teacherId,
    cancelReason: { stringValue: reason },
  };
  const audit: GradeFields = {
    at,
    reason: fields.cancelReason,
    ...Object.fromEntries(
      Object.entries(counts).map(([name, n]) => [
        name,
        { integerValue: String(n) },
      ]),
    ),
  };
  // Eski testning guruhi qolmagan bo‘lsa ham uni bekor qilish mumkin.
  return {
    fields,
    audit,
    stats: stats.data.count ? stats.data : undefined,
    notifyGroup: g?.teacherId?.stringValue === teacher,
  };
}
