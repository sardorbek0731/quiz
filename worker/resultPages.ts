import { pageKey, signPage, readPage } from "./pageToken";
import type { ServiceEnv } from "./google";
import type { GradeDoc as Doc } from "./grades";

export const pageSize = 25;
export type ResultSnapshot = {
  readTime: string;
  allGraded: boolean;
  releaseUnavailable: boolean;
  numbered: boolean;
};
export type Member = {
  uid: string;
  name?: string;
  status: string;
  membershipId?: string;
};
// Eski a’zolikdagi ism faqat profil topilmasa ko‘rsatiladi.
type Page = ResultSnapshot & {
  rows: [
    uid: string,
    name: string | null,
    hasAttempt: boolean,
    membershipId?: string | null,
  ][];
  hasSlots: boolean;
};
const resultKey = (env: ServiceEnv, test: Doc) =>
  pageKey(env, "results", [
    test.name,
    test.updateTime,
    test.fields.teacherId.stringValue!,
  ]);

export async function resultPagination(
  env: ServiceEnv,
  test: Doc,
  snapshot: ResultSnapshot,
  roster: Member[],
  attempted: Set<string>,
  slots: Set<string>,
) {
  if (roster.length <= pageSize) return;
  const key = await resultKey(env, test);
  const more: Promise<string>[] = [];
  for (let start = pageSize; start < roster.length; start += pageSize) {
    const members = roster.slice(start, start + pageSize);
    const page: Page = {
      ...snapshot,
      rows: members.map(({ uid, name, status, membershipId }) => [
        uid,
        status === "approved" ? (name ?? "") : null,
        attempted.has(uid),
        membershipId,
      ]),
      hasSlots: members.some((m) => slots.has(m.uid)),
    };
    more.push(signPage(key, page));
  }
  return {
    size: pageSize,
    total: roster.length,
    more: await Promise.all(more),
  };
}

export async function readResultPage(
  env: ServiceEnv,
  test: Doc,
  now: number,
  header: string | null,
) {
  return readPage<Page>(await resultKey(env, test), now, header);
}
