import type { ServiceEnv } from "./google";
import { firestore } from "./groups";
import type { Env } from "./auth";

type Value = {
  stringValue?: string;
  integerValue?: string;
  timestampValue?: string;
  arrayValue?: { values?: Value[] };
};
type Doc = { name: string; fields: Record<string, Value> };

export async function listStudentTests(env: Env & ServiceEnv, uid: string) {
  const root = `projects/${env.VITE_FIREBASE_PROJECT_ID}/databases/(default)/documents`;

  async function read(path: string) {
    const response = await firestore(env, "batchGet", {
      documents: [`${root}/${path}`],
    });
    if (!response.ok) throw new Error("Firestore o'qilmadi");
    const [row] = (await response.json()) as { found?: Doc }[];
    return row.found?.fields;
  }

  const user = await read(`users/${uid}`);
  const groupIds =
    user?.groupIds?.arrayValue?.values?.map((v) => v.stringValue!) ?? [];
  const now = Date.now();

  const lists = await Promise.all(
    groupIds.map(async (groupId) => {
      const member = await read(`groups/${groupId}/members/${uid}`);
      if (member?.status.stringValue !== "approved") return [];

      const group = await read(`groups/${groupId}`);
      const response = await firestore(env, "runQuery", {
        structuredQuery: {
          from: [{ collectionId: "tests" }],
          where: {
            fieldFilter: {
              field: { fieldPath: "groupId" },
              op: "EQUAL",
              value: { stringValue: groupId },
            },
          },
        },
      });
      if (!response.ok) throw new Error("Firestore o'qilmadi");
      const rows = (await response.json()) as { document?: Doc }[];

      const items = rows.flatMap(({ document }) => {
        if (document?.fields.status.stringValue !== "published") return [];
        const f = document.fields;
        const opensAt = f.opensAt.timestampValue!;
        const closesAt = f.closesAt.timestampValue!;
        // Holatni server vaqti bo'yicha aniqlaymiz, o'quvchi soatiga ishonmaymiz
        const state =
          now < Date.parse(opensAt)
            ? "upcoming"
            : now < Date.parse(closesAt)
              ? "open"
              : "closed";
        return [
          {
            id: document.name.split("/").pop()!,
            title: f.title.stringValue!,
            groupName: group?.name.stringValue ?? "",
            duration: Number(f.duration.integerValue),
            opensAt,
            closesAt,
            state,
          },
        ];
      });

      return Promise.all(
        items.map(async (item) => {
          if (item.state !== "closed") return item;
          const permission = await read(`permissions/${item.id}_${uid}`);
          const retake =
            now < Date.parse(permission?.expiresAt?.timestampValue ?? "");
          return retake ? { ...item, state: "open" } : item;
        }),
      );
    }),
  );

  return Response.json(lists.flat());
}
