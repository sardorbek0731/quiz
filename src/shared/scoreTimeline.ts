import type { ScorePolicy } from "./scorePolicy";

export interface PublishedAttempt {
  attemptId: string;
  number: number | null;
  total: number;
  score: number;
  version: number;
  round?: number;
  releasedAt?: string;
  gradedAt?: string;
  changes: { version: number; before: number; after: number; at?: string }[];
}
type Score = {
  number: number | null;
  score: number;
  attemptId: string;
  total: number;
};
type Event = {
  version: number;
  release?: PublishedAttempt;
  at?: string;
  changes: (Score & { before: number })[];
  before?: Score;
  after?: Score;
};

// Bitta kalit faollashganda barcha urinishlar birgalikda o‘zgaradi.
// Shu versiyada keyinroq ochilgan yangi baholar alohida hodisalar.
export function scoreTimeline(
  items: PublishedAttempt[],
  policy: ScorePolicy,
  final: Pick<Score, "attemptId" | "score" | "total"> | null,
) {
  const batches = new Map<number, Event>();
  const events: Event[] = [];
  for (const item of items) {
    events.push({
      version: item.version,
      at: item.releasedAt,
      release: item,
      changes: [],
    });
    for (const change of item.changes) {
      const batch = batches.get(change.version) ?? {
        version: change.version,
        at: change.at,
        changes: [],
      };
      batch.changes.push({
        number: item.number,
        attemptId: item.attemptId,
        total: item.total,
        score: change.after,
        before: change.before,
      });
      batches.set(change.version, batch);
    }
  }
  events.push(...batches.values());
  events.sort(
    (a, b) =>
      a.version - b.version ||
      (a.release?.number ?? 0) - (b.release?.number ?? 0),
  );
  let known =
    !!final && items.every((i) => i.number !== null && i.total === final.total);
  const scores = new Map<string, Score>();
  let winner: Score | undefined;
  for (const event of events) {
    event.before = winner;
    if (event.release) scores.set(event.release.attemptId, event.release);
    for (const change of event.changes) {
      if (scores.get(change.attemptId)?.score !== change.before) known = false;
      scores.set(change.attemptId, change);
    }
    winner = undefined;
    for (const score of scores.values()) {
      if (
        !winner ||
        (policy === "latest"
          ? score.number! > winner.number!
          : score.score > winner.score ||
            (score.score === winner.score && score.number! < winner.number!))
      )
        winner = score;
    }
    event.after = winner;
  }
  known =
    known &&
    winner?.attemptId === final?.attemptId &&
    winner?.score === final?.score;
  return { events, known };
}
