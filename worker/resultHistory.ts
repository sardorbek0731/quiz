import { historyAttemptId, readAttemptId, staleAttempt } from "./attemptId";
import {
  currentGrade,
  historyPageSize,
  integer,
  validGrade,
  versionOf,
  type GradeDoc as Doc,
} from "./grades";
import { gradeHistory, checkedChanges } from "./gradeHistory";
import type { HistoryStore } from "./historyStore";
import { round, snapshotTime } from "./releaseRounds";

const json = (data: unknown) =>
  Response.json(data, { headers: { "Cache-Control": "private, no-store" } });
const unavailable = () =>
  Response.json(
    { error: "O‘zgarishlar tarixi to‘liq olinmadi. Qayta urinib ko‘ring." },
    { status: 503 },
  );

// Bir marta yoziladigan davrlar. Qayta ochish vaqti e’lon vaqti emas.
async function releases(store: HistoryStore, numbers: number[]) {
  if (!store.readTime) throw new Error("Tarix nusxasi topilmadi");
  const doc = store.testDoc!;
  const test = doc.fields;
  const mode = test.results?.stringValue ?? "afterClose";
  const path = (n: number) => "resultReleases/" + store.testId + "_" + n;
  const get = numbers.length ? await store.read(numbers.map(path)) : undefined;
  return (n: number) => {
    const saved = get?.(path(n));
    const boundary = test.scheduleBoundary?.mapValue?.fields;
    const pending =
      !saved && integer(boundary?.nextRound) === n && round(test) === n;
    const f = pending
      ? {
          ...boundary?.releaseStats?.mapValue?.fields,
          closesAt: boundary!.closesAt,
        }
      : saved?.fields;
    if (
      saved &&
      (saved.fields.testId?.stringValue !== store.testId ||
        saved.fields.teacherId?.stringValue !== test.teacherId.stringValue ||
        saved.fields.mode?.stringValue !== mode ||
        round(saved.fields) !== n)
    )
      throw new Error("E’lon davri mos emas");
    const closed = f?.closesAt?.timestampValue;
    const recordedAt = pending
      ? doc.updateTime
      : (saved?.fields.scheduleChangedAt?.timestampValue ?? saved?.updateTime);
    return {
      number: n,
      version: saved?.fields.keyVersion ? versionOf(saved.fields) : undefined,
      recordedAt,
      count: f?.count ? integer(f.count) : undefined,
      releasedAt:
        mode === "manual"
          ? recordedAt
          : mode === "afterClose"
            ? closed
            : f?.releasedAt?.timestampValue,
    };
  };
}

export async function releaseHistory(
  store: HistoryStore,
  params: URLSearchParams,
) {
  const doc = store.testDoc!;
  const test = doc.fields;
  const mode = test.results?.stringValue ?? "afterClose";
  const last = round(test);
  const start = Number(params.get("cursor") ?? last);
  if (
    !Number.isSafeInteger(start) ||
    start < 0 ||
    start > last ||
    (params.has("cursor") && params.get("revision") !== doc.updateTime)
  )
    return staleAttempt();
  const numbers = Array.from(
    { length: Math.min(start, historyPageSize) },
    (_, i) => start - i,
  );
  try {
    const record = await releases(store, numbers);
    const close = test.closesAt?.timestampValue;
    const at =
      test.status?.stringValue === "cancelled"
        ? Date.parse(test.cancelledAt?.timestampValue ?? "")
        : snapshotTime(store.readTime);
    return json({
      mode,
      revision: doc.updateTime,
      items: numbers.map(record),
      nextCursor:
        start > numbers.length ? String(start - numbers.length) : null,
      ...(mode === "afterClose" &&
        Date.parse(close ?? "") <= at && {
          currentClose: close,
        }),
    });
  } catch {
    return unavailable();
  }
}

// O‘quvchi ham, o‘qituvchi ham aynan e’lon qilingan baholarni solishtiradi.
// Yopiq ballar, kalitlar va o‘qituvchining izohlari javobga kirmaydi.
export async function resultHistory(
  store: HistoryStore,
  rows: { doc: Doc; number: number | null }[],
  current: Doc | undefined,
  released: boolean,
  page: number,
  teacher: boolean,
) {
  const test = store.testDoc!.fields;
  const mode = test.results?.stringValue ?? "afterClose";
  const visible = rows.flatMap(({ doc, number }) => {
    const f = currentGrade(test, doc.fields);
    if (
      !(doc === current
        ? released
        : f.releasedAtArchive?.booleanValue === true) ||
      !validGrade(test, f)
    )
      return [];
    const id = doc === current ? readAttemptId(f)! : historyAttemptId(doc);
    return [{ id, number, f }];
  });
  const numbers = [
    ...new Set(
      visible.map(({ f }) => round(f) + 1).filter((n) => n <= round(test)),
    ),
  ];
  try {
    const [changes, record, view] = await Promise.all([
      gradeHistory(
        store,
        test,
        visible.map((r) => r.id),
      ),
      releases(store, numbers),
      teacher && rows[0]?.doc === current
        ? store.readOne("resultViews/" + store.testId + "_" + store.studentId)
        : undefined,
    ]);
    const items = visible.map(({ id, number, f }) => {
      const all = checkedChanges(changes, id, f);
      const total = integer(f.total);
      const version = versionOf(f);
      const publicRows = all.filter((c) => c.released === true);
      const score = integer(f.score);
      const first = publicRows[0];
      const gradedAt = f.gradedAt?.timestampValue;
      const period = round(f) + 1;
      const saved = period <= round(test) ? record(period) : undefined;
      if (
        mode === "manual" &&
        saved?.version &&
        all.some((c) =>
          c.released ? c.version <= saved.version! : c.version > saved.version!,
        )
      )
        throw new Error("E’lon versiyasi mos emas");
      let releasedAt = saved?.releasedAt;
      if (mode === "instant") releasedAt = gradedAt;
      if (mode === "afterClose") {
        const close =
          f.releaseClose?.timestampValue ??
          (saved ? saved.releasedAt : test.closesAt?.timestampValue);
        const at = Math.max(
          Date.parse(close ?? ""),
          Date.parse(gradedAt ?? ""),
        );
        releasedAt = Number.isFinite(at)
          ? new Date(at).toISOString()
          : undefined;
      }
      return {
        attemptId: id,
        number,
        total,
        gradedAt,
        releasedAt,
        round:
          mode === "instant" || (mode === "afterClose" && !saved)
            ? undefined
            : period,
        score: first?.before ?? score,
        version: first ? first.version - 1 : version,
        changes: publicRows
          .filter((c) => c.before !== c.after)
          .map(({ before, after, version, at }) => ({
            before,
            after,
            version,
            at,
          })),
      };
    });
    const seen = view?.fields;
    return json({
      items,
      mode,
      nextCursor: page > 0 ? String(page - 1) : null,
      ...(seen?.viewedAt && {
        seen: {
          attemptId: seen.resultId.stringValue,
          version: integer(seen.version),
          at: seen.viewedAt.timestampValue,
          current:
            integer(seen.version) === versionOf(test) &&
            seen.resultId.stringValue ===
              (released && current
                ? readAttemptId(current.fields)
                : current?.fields.previousReleasedId?.stringValue),
        },
      }),
    });
  } catch {
    return unavailable();
  }
}
