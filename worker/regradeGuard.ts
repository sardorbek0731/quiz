import type { Env } from "./auth";
import type { ServiceEnv } from "./google";
import type { GradeDoc } from "./grades";
import { firestore, firestoreRows } from "./groups";

type JobRow = { found?: GradeDoc; missing?: string };
const unavailable = {
  status: 503,
  error: "Qayta baholash holatini tekshirib bo‘lmadi. Qayta urinib ko‘ring.",
};

export const regradePath = (root: string, id: string) =>
  `${root}/regradeJobs/${id}`;

// Yozuvchi amal holatni o‘z tranzaksiyasida tekshiradi. Hujjat yo‘qligi
// va serverdan ushbu hujjatga javob kelmagani ikki xil holat.
export function regradeBlock(rows: JobRow[], path: string) {
  const row = rows.find((r) => r.found?.name === path || r.missing === path);
  if (row?.missing === path) return;
  switch (row?.found?.fields?.status?.stringValue) {
    case "running":
      return {
        status: 409,
        error: "Kalit bo‘yicha qayta baholash tugashini kuting.",
      };
    case "previewing":
    case "ready":
    case "done":
    case "stale":
      return;
    default:
      return unavailable;
  }
}

// O‘qituvchi hisoboti va o‘quvchi tasdig‘i uchun faqat holat kifoya.
export async function readRegradeBlock(
  env: Env & ServiceEnv,
  path: string,
  readTime?: string,
) {
  try {
    const response = await firestore(env, "batchGet", {
      documents: [path],
      mask: { fieldPaths: ["status"] },
      readTime,
    });
    if (!response.ok) return unavailable;
    return regradeBlock(await firestoreRows<JobRow>(response), path);
  } catch {
    return unavailable;
  }
}
