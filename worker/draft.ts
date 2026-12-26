export const isId = (id: string) => /^[0-9a-f-]{36}$/.test(id);

export interface Draft {
  title: string;
  groupId: string;
  duration: number | null;
  opensAt: string;
  closesAt: string;
  shuffle: boolean;
  results: string;
  questionIds: string[];
  questionVersions: Record<string, string>;
}

export function parseDraft(body: Record<string, unknown>): Draft | string {
  const title = typeof body.title === "string" ? body.title.trim() : "";
  const groupId = body.groupId ?? "";
  const duration = body.duration === "" ? null : body.duration ?? null;
  const opensAt = body.opensAt ?? "";
  const closesAt = body.closesAt ?? "";
  const results = body.results ?? "afterClose";
  const questionIds = body.questionIds ?? [];

  if (!title || title.length > 100) return "Test nomini kiriting (100 belgigacha)";
  if (typeof groupId !== "string" || (groupId && !isId(groupId))) {
    return "Guruhni tekshiring";
  }
  if (duration !== null &&
      (typeof duration !== "number" || !Number.isInteger(duration) ||
       duration < 1 || duration > 300)) {
    return "Davomiylik 1-300 daqiqa bo'lsin";
  }
  if (typeof opensAt !== "string" || (opensAt && !Number.isFinite(Date.parse(opensAt)))) {
    return "Ochilish vaqti noto'g'ri";
  }
  if (typeof closesAt !== "string" || (closesAt && !Number.isFinite(Date.parse(closesAt)))) {
    return "Yopilish vaqti noto'g'ri";
  }
  if (opensAt && closesAt && Date.parse(closesAt) <= Date.parse(opensAt)) {
    return "Yopilish vaqti ochilish vaqtidan keyin bo'lsin";
  }
  if (typeof results !== "string" || !["instant", "afterClose", "manual"].includes(results)) {
    return "Natija ko'rsatish turini tanlang";
  }
  if (body.shuffle !== undefined && typeof body.shuffle !== "boolean") {
    return "Aralashtirish sozlamasini tekshiring";
  }
  if (!Array.isArray(questionIds) || questionIds.length > 100 ||
      !questionIds.every((id) => typeof id === "string" && isId(id))) {
    return "Bankdan ko'pi bilan 100 ta savol tanlang";
  }
  const versions = body.questionVersions ?? {};
  if (typeof versions !== "object" || Array.isArray(versions)) {
    return "Savollar versiyasini tekshiring";
  }
  const questionVersions: Record<string, string> = {};
  for (const id of questionIds) {
    const version = (versions as Record<string, unknown>)[id];
    if (version === undefined) continue;
    if (typeof version !== "string" || !version || version.length > 100) {
      return "Savol versiyasini tekshiring";
    }
    questionVersions[id] = version;
  }
  return {
    title, groupId, duration,
    opensAt: opensAt && new Date(opensAt).toISOString(),
    closesAt: closesAt && new Date(closesAt).toISOString(),
    shuffle: body.shuffle ?? true,
    results,
    questionIds: [...new Set(questionIds)],
    questionVersions,
  };
}

export function publishError(draft: Draft) {
  const missing = [];
  if (!draft.groupId) missing.push("guruh");
  if (!draft.duration) missing.push("davomiylik");
  if (!draft.opensAt) missing.push("ochilish vaqti");
  if (!draft.closesAt) missing.push("yopilish vaqti");
  if (!draft.questionIds.length) missing.push("kamida bitta savol");
  if (missing.length) return "E'lon qilish uchun yetishmayapti: " + missing.join(", ");
  if (Date.parse(draft.closesAt) <= Date.now()) {
    return "Yopilish vaqti o'tib ketgan. Qoralamadagi vaqtni yangilang.";
  }
}
