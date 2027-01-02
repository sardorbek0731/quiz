import { hasVisibleText } from "./identity.ts";

export function groupNameLabel(name?: string) {
  return hasVisibleText(name) ? name : "Guruh nomi topilmadi";
}

export function testTitleLabel(title?: string) {
  return hasVisibleText(title) ? title : "Test nomi topilmadi";
}

// Bir guruh bir nechta testda uchrashi mumkin. Faqat turli IDlarning
// boshlanishi bir xil bo‘lsa, ikkalasini ham to‘liq ko‘rsatamiz.
export function idLabels(ids: string[]) {
  const first = new Map<string, string | null>();
  for (const id of ids) {
    const prefix = id.slice(0, 8);
    if (!first.has(prefix)) first.set(prefix, id);
    else if (first.get(prefix) !== id) first.set(prefix, null);
  }
  return (id: string) => {
    const prefix = id.slice(0, 8);
    return first.has(prefix) && first.get(prefix) !== id ? id : prefix;
  };
}

export function groupLabels(ids: string[]) {
  const label = idLabels(ids);
  return (id: string, name?: string) =>
    id
      ? `${groupNameLabel(name)} (guruh ID ${label(id)})`
      : "Guruh tanlanmagan";
}

export function testLabels(testIds: string[] | null, groupIds: string[]) {
  // Sahifalangan arxivda boshqa sahifalardagi IDlar noma’lum.
  const test = testIds ? idLabels(testIds) : (id: string) => id;
  const group = groupLabels(groupIds);
  return (id: string, info: { groupId: string; groupName?: string }) =>
    `Test ID ${test(id)} · ${group(info.groupId, info.groupName)}`;
}

export interface TestSource {
  testId: string;
  title: string;
  group?: string;
  groupId?: string;
}

export function sourceLabels(sources: TestSource[]) {
  const test = idLabels(sources.map((s) => s.testId));
  const group = groupLabels(sources.map((s) => s.groupId ?? ""));
  return (s: TestSource) =>
    [
      `“${testTitleLabel(s.title)}”`,
      `Test ID ${test(s.testId)}`,
      s.groupId ? group(s.groupId, s.group) : s.group,
    ]
      .filter(Boolean)
      .join(" · ");
}

export function questionCountLabel(count?: number) {
  return count == null ? "Savollar soni noma’lum" : `${count} ta savol`;
}

export function entrySchedule(opensAt: string, closesAt: string) {
  const start = Date.parse(opensAt);
  const end = Date.parse(closesAt);
  if (!Number.isFinite(start) && !Number.isFinite(end))
    return "Kirish vaqti belgilanmagan";
  return [
    "Umumiy kirish",
    Number.isFinite(start) && `${new Date(start).toLocaleString()} dan`,
    Number.isFinite(end) && `${new Date(end).toLocaleString()} gacha`,
  ]
    .filter(Boolean)
    .join(" ");
}
