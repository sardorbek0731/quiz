import type { Env } from "./auth";
import type { ServiceEnv } from "./google";
import { firestore, firestoreRows, rootOf, type ReadScope } from "./groups";
import {
  list,
  versionOf,
  type GradeDoc as Doc,
  type GradeFields as Fields,
} from "./grades";
import { analysisModeOf } from "./analysisPolicy";
import { findTests, type Search } from "./questionLookup";
import { effectiveTest } from "./releaseRounds";

type Database = Env & ServiceEnv;
export type TestKind = "control" | "practice";
export const testKindOf = (fields: Fields): TestKind =>
  fields.testKind?.stringValue === "practice" ? "practice" : "control";
export const usagePath = (teacher: string) => "questionUsageChanges/" + teacher;
export const usageGate = (root: string, teacher: string) =>
  root + "/" + usagePath(teacher);
export const usageChange = (root: string, teacher: string) => ({
  update: {
    name: usageGate(root, teacher),
    fields: { revision: { stringValue: crypto.randomUUID() } },
  },
});

export async function digest(value: unknown) {
  const hash = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify(value)),
  );
  return Array.from(new Uint8Array(hash), (n) =>
    n.toString(16).padStart(2, "0"),
  ).join("");
}

// To‘liq kenglikdagi ASCII ni tenglashtiramiz. NFKC daraja va indekslarni
// ham oddiy raqamlarga aylantiradi, masalan 2² va 22 teng bo‘lib qoladi.
export function questionText(text = "") {
  return (
    text
      .replace(/[\u00ad\u200b\u2060\ufeff\p{Bidi_Control}]/gu, "")
      .replace(/[\uff01-\uff5e]/gu, (c) =>
        String.fromCharCode(c.charCodeAt(0) - 0xfee0),
      )
      // ZWJ va ZWNJ forscha matn va emojilarda muhim. Faqat lotincha
      // yoki ASCII belgilar orasida, bo‘sh joy va satr chetlarida olib tashlaymiz.
      .replace(
        /(?<=^|[\s\x21-\x7e\p{Script=Latin}])[\u200c\u200d]+(?=$|[\s\x21-\x7e\p{Script=Latin}])/gu,
        "",
      )
      .normalize("NFC")
      .trim()
      .replace(/\s+/gu, " ")
  );
}
const printVersion = "v3:";
// Mavzu, kalit yoki variantlar tartibini o‘zgartirish savolni yangilamaydi.
export async function questionPrint(
  fields: Fields,
  source: "bank" | "snapshot" = "bank",
) {
  // Eski nusxada ko‘rinmas belgilardan iborat matn ham saqlangan bo‘lishi
  // mumkin. Uni bo‘sh satr sifatida solishtiramiz. Yo‘q maydon esa xato.
  function label(raw?: string) {
    if (!raw?.trim()) return;
    const normalized = questionText(raw);
    if (normalized || source === "snapshot") return normalized;
  }
  const text = label(fields.text?.stringValue);
  const choices = list(fields.options).map((o) =>
    label(o.mapValue?.fields?.text?.stringValue),
  );
  if (text === undefined || choices.length < 2 || choices.includes(undefined))
    return;
  return printVersion + (await digest([text, choices.sort()]));
}

export type Question = { id: string; version?: string | null; print?: string };
export function questionsOf(fields: Fields): Question[] {
  const versions = fields.questionVersions?.mapValue?.fields;
  const prints = fields.questionPrints?.mapValue?.fields;
  return list(fields.questionIds).map((q) => {
    const id = q.stringValue!;
    const print = prints?.[id]?.stringValue;
    // Eski imzolarni nashr paytidagi nusxadan qayta hisoblaymiz.
    return {
      id,
      version: versions?.[id]?.stringValue,
      print:
        print?.startsWith(printVersion) &&
        /^[a-f0-9]{64}$/.test(print.slice(printVersion.length))
          ? print
          : undefined,
    };
  });
}
export async function savedQuestions(questions: Question[], content?: Fields) {
  const values = list(content?.questions);
  if (
    !values.length ||
    (questions.length && questions.length !== values.length)
  )
    throw new Error("Test savollarini tekshirib bo‘lmadi.");
  return Promise.all(
    values.map(async (value, i) => {
      const f = value.mapValue?.fields;
      const id = f?.id?.stringValue;
      const current = questions[i];
      if (!f || !id || (current && current.id !== id))
        throw new Error("Test savollari o‘zgargan.");
      const print = await questionPrint(f, "snapshot");
      if (!print || (current?.print && print !== current.print))
        throw new Error("Test savoli to‘liq emas yoki o‘zgargan.");
      return { ...current, id, print, text: f.text?.stringValue };
    }),
  );
}

function indexOf(questions: Question[]) {
  const byId = new Map(questions.map((q) => [q.id, q]));
  const prints = new Set(questions.flatMap((q) => (q.print ? [q.print] : [])));
  function match(q: Question) {
    const other = byId.get(q.id);
    if (other?.version && other.version === q.version) return "same";
    if (q.print && prints.has(q.print)) return "identical";
    if (!other) return;
    if (other.print && q.print) return "different";
    return other.version && q.version ? "different" : "unknown";
  }
  return { byId, prints, match };
}

export function readUsageDocs(
  env: Database,
  paths: string[],
  fieldPaths: string[],
  scope?: ReadScope,
  batch = 100,
) {
  return readBatch(env, paths, fieldPaths, (doc) => doc.fields, scope, batch);
}

export async function readBatch<T>(
  env: Database,
  paths: string[],
  fieldPaths: string[],
  select: (doc: Doc) => T,
  scope?: ReadScope,
  batch = 100,
) {
  const root = rootOf(env);
  const found = new Map<string, T>();
  for (let start = 0; start < paths.length; start += batch) {
    const pending = new Set(
      paths.slice(start, start + batch).map((p) => root + "/" + p),
    );
    const response = await firestore(env, "batchGet", {
      documents: [...pending],
      mask: { fieldPaths },
      ...scope,
    });
    const rows = await firestoreRows<{ found?: Doc; missing?: string }>(
      response,
    );
    for (const { found: doc, missing } of rows) {
      const name = doc?.name ?? missing;
      if (!name || !pending.delete(name))
        throw new Error("Hujjat manzili mos emas.");
      if (doc) found.set(name.slice(root.length + 1), select(doc));
    }
    if (pending.size) throw new Error("Savollar tarixi to‘liq o‘qilmadi.");
  }
  return found;
}

type UsagePurpose = "review" | "grant";

export async function usageTests(
  env: Database,
  teacherId: string,
  include: "history" | ((doc: Doc) => boolean),
  scope?: ReadScope,
  search: Search & { brief?: boolean } = {},
) {
  const fields = [
    "teacherId",
    "status",
    "archive",
    "analysisMode",
    "analysisOpenedAt",
    "keyVersion",
    "questionIds",
    "questionVersions",
    "questionPrints",
  ];
  if (!search.brief)
    fields.push(
      "title",
      "testKind",
      "groupId",
      "opensAt",
      "closesAt",
      "scheduleBoundary",
    );
  const summary = include === "history" && search.brief;
  const { docs: found, needsIndex } = await findTests(
    env,
    teacherId,
    scope,
    fields,
    { ...search, summary },
  );
  const docs = found.filter((d) => include === "history" || include(d));
  let incomplete = false;
  const tests = docs.map((doc) => {
    const f = effectiveTest(doc).fields;
    const id = doc.name.split("/").pop()!;
    return {
      testId: id,
      title: f.title?.stringValue,
      groupId: search.brief ? undefined : f.groupId?.stringValue,
      kind: testKindOf(f),
      status: f.status?.stringValue,
      opensAt: f.opensAt?.timestampValue,
      closesAt: f.closesAt?.timestampValue,
      openedAt: f.analysisOpenedAt?.timestampValue,
      keyVersion: versionOf(f),
      mode: analysisModeOf(f),
      questions: questionsOf(f),
    };
  });
  // Avval e’lon qilingan testlarda bankdagi bugungi matnni emas, saqlangan nusxani o‘qiymiz.
  const legacy = tests.filter(
    (t) =>
      t.status !== "draft" &&
      (!t.questions.length || t.questions.some((q) => !q.print)),
  );
  for (let i = 0; i < legacy.length; i += 10) {
    const part = legacy.slice(i, i + 10);
    const snapshots = await readUsageDocs(
      env,
      part.map((t) => "testContent/" + t.testId),
      ["questions"],
      scope,
    );
    for (const t of part) {
      const content = snapshots.get("testContent/" + t.testId);
      try {
        t.questions = await savedQuestions(t.questions, content);
      } catch (error) {
        // Bank tarixida saqlangan ID bo‘yicha izlash mumkin. Ruxsat berish
        // uchun esa nusxani to‘liq solishtirish shart.
        if (include !== "history") throw error;
        incomplete = true;
      }
    }
  }
  const indexed = tests.map(({ questions, ...test }) => ({
    ...test,
    index: indexOf(questions),
  }));
  const matched = search.questions
    ? indexed.filter(({ index }) => {
        return search.questions!.some((q) => {
          const match = index.match(q);
          return match && (include === "history" || match !== "different");
        });
      })
    : indexed;
  // Indekssiz eski yozuvlarda ham sahifa chegarasi moslikdan keyin qo‘llanadi.
  const selected = search.page
    ? matched
        .filter((t) => !search.page!.after || t.testId > search.page!.after)
        .sort((a, b) =>
          a.testId < b.testId ? -1 : a.testId > b.testId ? 1 : 0,
        )
        .slice(0, search.page.limit)
    : matched;
  const paths = [
    ...new Set(
      selected.flatMap((t) => (t.groupId ? ["groups/" + t.groupId] : [])),
    ),
  ];
  const groups = await readUsageDocs(env, paths, ["teacherId", "name"], scope);
  const items = selected.map(({ groupId, ...test }) => {
    const group = groups.get("groups/" + groupId);
    const owned = group?.teacherId?.stringValue === teacherId;
    return {
      ...test,
      groupId: owned ? groupId : undefined,
      group: owned ? group.name?.stringValue : undefined,
    };
  });
  return { items, incomplete, needsIndex: !!needsIndex };
}

type UsageTest = Awaited<ReturnType<typeof usageTests>>["items"][number];
// Har bir bank savoli uchun o‘qituvchining barcha testlarini qayta aylanmaymiz.
export function bankHistory(tests: UsageTest[]) {
  const byId = new Map<string, UsageTest[]>(),
    byPrint = new Map<string, UsageTest[]>();
  function add(map: Map<string, UsageTest[]>, key: string, test: UsageTest) {
    const entries = map.get(key);
    if (entries) entries.push(test);
    else map.set(key, [test]);
  }
  for (const test of tests) {
    for (const id of test.index.byId.keys()) add(byId, id, test);
    for (const print of test.index.prints) add(byPrint, print, test);
  }
  function matches(question: Question) {
    const found = new Set(byId.get(question.id));
    if (question.print)
      for (const test of byPrint.get(question.print) ?? []) found.add(test);
    return found;
  }
  return {
    full: (question: Question) =>
      Array.from(matches(question), ({ index, ...test }) => ({
        ...test,
        relation: index.match(question),
      })),
    summary(question: Question) {
      const found = matches(question);
      let exposed = 0,
        full = false;
      for (const t of found)
        if (t.openedAt && t.index.match(question) !== "different") {
          exposed++;
          if (t.mode === "full") full = true;
        }
      return { count: found.size, exposed, full };
    },
  };
}

export function overlaps(tests: UsageTest[], questions: Question[]) {
  return tests.flatMap(({ index, ...test }) => {
    const numbers = questions.flatMap((q, i) => {
      const relation = index.match(q);
      return relation && relation !== "different" ? [i + 1] : [];
    });
    return numbers.length ? [{ ...test, numbers }] : [];
  });
}

export async function priorExposure(
  env: Database,
  test: Doc,
  transaction?: string,
  purpose?: UsagePurpose,
) {
  const scope = transaction ? { transaction } : undefined;
  // Bekor qilingan testning avval ochilgan tahlili ham ko‘rilgan bo‘lishi mumkin.
  let questions = questionsOf(test.fields);
  if (!questions.length || questions.some((q) => !q.print)) {
    const path = "testContent/" + test.name.split("/").pop();
    const content = await readUsageDocs(env, [path], ["questions"], scope);
    questions = await savedQuestions(questions, content.get(path));
  }
  const { items: tests } = await usageTests(
    env,
    test.fields.teacherId.stringValue!,
    (doc) => doc.name !== test.name && !!doc.fields.analysisOpenedAt,
    scope,
    { questions, disclosed: true, brief: purpose === "grant" },
  );
  const sources = overlaps(tests, questions).sort((a, b) =>
    a.testId.localeCompare(b.testId),
  );
  if (
    sources.some((s) => !Number.isSafeInteger(s.keyVersion) || s.keyVersion < 1)
  )
    throw new Error("Ochiq tahlil kaliti tekshirilmadi.");
  // Dastlabki kalitdagi eski tasdiq amal qiladi. Yangi kalit faollashgach
  // avvalgi ogohlantirishga asoslanib qayta ruxsat berib bo‘lmaydi.
  const revision = sources.length
    ? await digest([
        test.name,
        sources.map((s) => [
          s.testId,
          s.openedAt,
          s.mode,
          s.numbers,
          ...(s.keyVersion === 1 ? [] : [s.keyVersion]),
        ]),
      ])
    : undefined;
  return { sources, revision };
}

export async function exposureError(
  env: Database,
  test: Doc,
  transaction?: string,
  purpose?: UsagePurpose,
) {
  if (testKindOf(test.fields) === "practice") return;
  const exposure = await priorExposure(env, test, transaction, purpose).catch(
    () => null,
  );
  if (!exposure)
    return Response.json(
      { error: "Savollar tarixini tekshirib bo‘lmadi. Qayta urinib ko‘ring." },
      { status: 503 },
    );
  if (
    exposure.revision &&
    exposure.revision !== test.fields.acceptedExposure?.stringValue
  )
    return Response.json(
      {
        error:
          "Bu nazorat testidagi savollar boshqa test tahlilida ochilgan. Yangi test uchun savollarni qayta ko‘rib chiqing.",
      },
      { status: 409 },
    );
}
