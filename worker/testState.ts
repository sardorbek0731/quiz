import type { Env } from "./auth";
import type { ServiceEnv } from "./google";
import { isCurrentAttempt } from "./attemptId";
import type { GradeDoc } from "./grades";
import { firestore, firestoreRows, type ReadScope } from "./groups";
import { effectiveTest, snapshotTime } from "./releaseRounds";
import {
  attemptDeadline,
  attemptTimingFields,
  entryWindow,
  personalTime,
} from "./timing";

type Database = Env & ServiceEnv;

// Bitta testga alohida so‘rov yubormaymiz. Faol urinishning muddati
// uchun javoblar, baholar yoki o‘quvchi profili kerak emas.
export async function activeAttempts(
  env: Database,
  ids: string[],
  scope: ReadScope,
) {
  const fields = [
    "testId",
    "studentId",
    "teacherId",
    "attemptId",
    ...attemptTimingFields,
  ];
  const response = await firestore(env, "runQuery", {
    ...scope,
    structuredQuery: {
      from: [{ collectionId: "attempts" }],
      select: { fields: fields.map((fieldPath) => ({ fieldPath })) },
      where: {
        compositeFilter: {
          op: "AND",
          filters: [
            {
              fieldFilter: {
                field: { fieldPath: "testId" },
                op: "IN",
                value: {
                  arrayValue: {
                    values: ids.map((stringValue) => ({ stringValue })),
                  },
                },
              },
            },
            {
              fieldFilter: {
                field: { fieldPath: "status" },
                op: "EQUAL",
                value: { stringValue: "active" },
              },
            },
          ],
        },
      },
    },
  });
  return firestoreRows<{ document?: GradeDoc }>(response);
}

type State = { phase: string; refreshInMs?: number; canFinish?: boolean };

export async function teacherStates(
  env: Database,
  docs: GradeDoc[],
  readTime?: string,
) {
  const now = snapshotTime(readTime);
  const states = new Map<string, State>();
  const closed = new Map<string, GradeDoc>();
  for (const doc of docs) {
    const id = doc.name.split("/").pop()!;
    const f = doc.fields;
    const status = f.status.stringValue!;
    if (status !== "published") {
      states.set(id, { phase: status });
      continue;
    }
    const phase = entryWindow(f, now);
    if (phase === "scheduled" || phase === "open") {
      const end = phase === "scheduled" ? f.opensAt : f.closesAt;
      states.set(id, {
        phase,
        refreshInMs: Date.parse(end.timestampValue!) - now,
      });
    } else {
      states.set(id, { phase: phase === "closed" ? "finished" : phase });
      // Hatto avval ochilmay qolgan eski testda ham keyinroq o‘quvchiga
      // alohida ruxsat berilgan bo‘lishi mumkin.
      if (
        !f.analysisOpenedAt &&
        (phase === "closed" ||
          (phase === "unopened" &&
            now >= Date.parse(f.opensAt.timestampValue!)))
      )
        closed.set(id, effectiveTest(doc));
    }
  }

  const ids = [...closed.keys()];
  for (let i = 0; i < ids.length; i += 30) {
    const batch = ids.slice(i, i + 30);
    const rows = readTime
      ? await activeAttempts(env, batch, { readTime }).catch(() => null)
      : null;
    // O‘qish uzilganida «faol urinish yo‘q» degan xulosa chiqarmaymiz.
    if (!rows) {
      for (const id of batch) states.set(id, { phase: "unverified" });
      continue;
    }
    for (const { document } of rows) {
      if (!document) continue;
      const id = document.fields.testId?.stringValue;
      if (!id || !batch.includes(id)) continue;
      const test = closed.get(id)!;
      const end = isCurrentAttempt(document, test)
        ? attemptDeadline(test.fields, document.fields)
        : NaN;
      const state = states.get(id)!;
      if (!Number.isFinite(end)) states.set(id, { phase: "unverified" });
      else if (end > now && state.phase !== "unverified") {
        // Oxirgi oddiy urinish tugagach «Yakunlash» tugmasini olib
        // tashlaymiz. Shaxsiy vaqtli urinishlar keyinroq tugashi mumkin.
        const canFinish = !personalTime(test.fields, document.fields);
        if (state.canFinish && !canFinish) continue;
        const previous =
          state.canFinish === canFinish ? state.refreshInMs : undefined;
        states.set(id, {
          phase: "closed",
          canFinish,
          refreshInMs: Math.max(end - now, previous ?? 0),
        });
      }
    }
  }
  return states;
}
