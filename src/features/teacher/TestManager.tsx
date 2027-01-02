import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type SubmitEvent,
} from "react";
import {
  entrySchedule,
  groupNameLabel,
  testTitleLabel,
  idLabels,
  questionCountLabel,
  testLabels,
} from "../../shared/testIdentity";
import { api } from "../../shared/api";
import { hasVisibleText } from "../../shared/identity";
import { scheduleTestRefresh } from "../../shared/testRefresh";
import { DraftQuestions, type Selection } from "./DraftQuestions";
import type { SelectedQuestion } from "./useQuestionBank";
import { scoreLabels, type ScorePolicy } from "../../shared/scorePolicy";
import { TestControls } from "./TestControls";
import { ScheduleHistory } from "./ScheduleHistory";
import { TestResults } from "./TestResults";
import { kindLabels, type TestKind } from "../../shared/testKind";
import { PublishDialog, type PublicationReview } from "./PublishDialog";
import { analysisLabels, type AnalysisMode } from "../../shared/analysisMode";

interface Group {
  archived?: boolean;
  id: string;
  name: string;
}
interface Test {
  testKind: TestKind;
  id: string;
  title: string;
  groupId: string;
  questionCount?: number;
  duration: number | null;
  opensAt: string;
  closesAt: string;
  timingMode: "fixed" | "full";
  results: string;
  scorePolicy: ScorePolicy;
  analysisMode: AnalysisMode;
  analysisOpenedAt?: string;
  status: string;
  cancelledAt?: string;
  archivedAt?: string;
  phase: string;
  canFinish?: boolean;
  refreshInMs?: number;
  revision: string;
}
interface Draft {
  testKind: TestKind;
  revision: string;
  title: string;
  groupId: string;
  duration: number | null;
  opensAt: string;
  closesAt: string;
  timingMode: Test["timingMode"];
  shuffleQuestions: boolean;
  shuffleOptions: boolean;
  results: string;
  scorePolicy: ScorePolicy;
  analysisMode: AnalysisMode;
  questionIds: string[];
  questionVersions: Record<string, string>;
  selected: SelectedQuestion[] | null;
}

async function load<T>(path: string): Promise<T> {
  const response = await api(path);
  if (!response.ok) throw new Error();
  return response.json();
}

// ISO vaqtni datetime-local maydoni formatiga o'tkazadi
function toLocal(iso?: string) {
  if (!iso) return "";
  const date = new Date(iso);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16);
}

const resultLabels: Record<string, string> = {
  instant: "Darhol",
  afterClose: "Testga kirish yopilgach",
  afterAll: "Kirish yopilib, barcha urinishlar baholangach",
  manual: "Men e'lon qilganda",
};

const phaseLabels: Record<string, string> = {
  draft: "Qoralama",
  scheduled: "Rejalashtirilgan",
  open: "Ochiq",
  closed: "Kirish yopilgan · faol urinishlar bor",
  finished: "Yakunlangan",
  cancelled: "Bekor qilingan",
  archived: "Arxivlangan",
  unopened: "Test ochilmagan · jadvalni tekshiring",
  invalid: "Jadvalni tekshiring",
  unverified: "Kirish yopilgan · faol urinishlarni tekshirib bo‘lmadi",
};

export function TestManager({ groups }: { groups: Group[] | null }) {
  const [tests, setTests] = useState<Test[] | null>(null);
  // null — asosiy ro‘yxat. Arxivda faqat joriy sahifa va orqaga
  // qaytish uchun avvalgi sahifalarning chegaralari saqlanadi.
  const [archive, setArchive] = useState<string[] | null>(null);
  const [nextPage, setNextPage] = useState<string | null>(null);
  const changes = useRef(0);
  const [form, setForm] = useState<string | null>(null); // "new" yoki test ID
  const [review, setReview] = useState<{
    id: string;
    numbers: number[];
  } | null>(null);
  const [shownId, setShownId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{
    test: Test;
    review: PublicationReview;
  } | null>(null);
  const [version, setVersion] = useState(0);
  const [listFailed, setListFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const reload = useCallback(() => setVersion((v) => v + 1), []);
  const archivedGroups = new Set(
    groups?.filter((g) => g.archived).map((g) => g.id),
  );
  const names = new Map(groups?.map((g) => [g.id, g.name]));
  const testIds = tests?.map((t) => t.id) ?? [];
  const identify = testLabels(archive ? null : testIds, [
    ...names.keys(),
    ...(tests?.map((t) => t.groupId) ?? []),
  ]);
  const testIdLabel = idLabels(testIds);
  const details = (test: Test) =>
    identify(test.id, {
      groupId: test.groupId,
      groupName: groups ? names.get(test.groupId) : "Guruh nomi yuklanmadi",
    });

  useEffect(() => {
    let active = true;
    const before = changes.current;
    let cancel: (() => void) | undefined;
    const path = "/api/teacher/tests";
    const after = archive?.at(-1);
    const page = archive
      ? load<{ items: Test[]; next: string | null }>(
          path +
            "?archive=1" +
            (after ? "&after=" + encodeURIComponent(after) : ""),
        )
      : load<Test[]>(path).then((items) => ({ items, next: null }));
    page
      .then(({ items, next }) => {
        if (!active) return;
        if (before !== changes.current) return reload();
        setTests(
          items.map((test) => ({ ...test, title: testTitleLabel(test.title) })),
        );
        setNextPage(next);
        setListFailed(false);
        if (!archive) cancel = scheduleTestRefresh(items, reload);
      })
      .catch(() => {
        if (active && before === changes.current) setListFailed(true);
      });
    return () => {
      active = false;
      cancel?.();
    };
  }, [version, archive, reload]);

  function showList(cursors: string[] | null) {
    setTests(null);
    setListFailed(false);
    setError("");
    setShownId(null);
    setNextPage(null);
    setArchive(cursors);
  }

  async function move(test: Test) {
    const message = archive
      ? "Test asosiy ro‘yxatga qaytarilsinmi? O‘quvchilar uchun kirish qayta ochilmaydi."
      : "Test arxivga o‘tkazilsinmi? Natijalar va tarix saqlanadi. Testni keyin qaytarish mumkin.";
    if (busy || !confirm(`“${test.title}”\n${details(test)}\n${message}`))
      return;
    setBusy(true);
    setError("");
    try {
      const response = await api("/api/teacher/test?id=" + test.id, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: archive ? "restore" : "archive",
          revision: test.revision,
        }),
      });
      if (!response.ok) {
        const data = await response.json();
        setError(data.error || "Testni ko‘chirib bo‘lmadi.");
        if (data.code !== "ARCHIVE_BLOCKED") reload();
        return;
      }
      changes.current++;
      setTests(
        (current) => current?.filter((row) => row.id !== test.id) ?? null,
      );
      setShownId((current) => (current === test.id ? null : current));
    } catch {
      setError("Amal natijasini tekshirib bo‘lmadi. Ro‘yxatni yangilang.");
      reload();
    } finally {
      setBusy(false);
    }
  }

  async function act(
    test: Test,
    method: "GET" | "POST" | "DELETE",
    confirmation?: string,
    copies = false,
  ) {
    if (
      busy ||
      (method === "DELETE" &&
        !confirm(
          `“${test.title}” qoralamasi o‘chirilsinmi?\n${details(test)}\n${questionCountLabel(test.questionCount)} · ${entrySchedule(test.opensAt, test.closesAt)}`,
        ))
    )
      return;
    setBusy(true);
    setError("");
    setReview(null);
    try {
      const preview = method === "GET";
      const path = `/api/teacher/test?id=${test.id}`;
      const response = await api(preview ? path + "&publishReview=1" : path, {
        method,
        cache: "no-store",
        headers: {
          "X-Draft-Revision": test.revision,
          ...(confirmation && { "X-Publish-Revision": confirmation }),
          ...(copies && { "X-Confirm-Duplicates": "1" }),
        },
      });
      if (preview || !response.ok) {
        const data = await response.json();
        if (
          (data.code === "PUBLISH_REVIEW" ||
            data.code === "REUSED_QUESTIONS") &&
          data.revision
        ) {
          setNotice({ test, review: data });
          return;
        }
        setError(data.error || "Testni tekshirib bo‘lmadi.");
      }
      if (!preview || response.status === 409 || response.status === 404)
        reload();
    } catch {
      setError("Server bilan bog'lanib bo'lmadi");
      if (method !== "GET") reload();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <h2>{archive ? "Testlar arxivi" : "Testlarim"}</h2>
      <button
        disabled={busy || !!form}
        onClick={() => showList(archive ? null : [])}
      >
        {archive ? "Asosiy ro‘yxatga qaytish" : "Arxivni ochish"}
      </button>
      {!archive &&
        tests?.some((test) => test.status === "published") &&
        !listFailed && (
          <button disabled={busy} onClick={reload}>
            Holatlarni yangilash
          </button>
        )}
      {!archive && review && !form && (
        <p role="status">
          Qoralama saqlandi (test ID {testIdLabel(review.id)}). E’lon qilishdan
          oldin quyidagi savollarni tekshiring — {review.numbers.join(", ")}.{" "}
          <button
            type="button"
            disabled={busy}
            onClick={() => setForm(review.id)}
          >
            Savollarni tekshirish
          </button>
        </p>
      )}
      {notice && (
        <PublishDialog
          key={notice.review.revision}
          review={notice.review}
          details={identify(notice.test.id, notice.review)}
          resultLabel={resultLabels[notice.review.results]}
          onClose={() => setNotice(null)}
          onEdit={() => {
            setForm(notice.test.id);
            setNotice(null);
          }}
          onPublish={(copies) => {
            setNotice(null);
            void act(notice.test, "POST", notice.review.revision, copies);
          }}
        />
      )}
      {!archive && !groups && (
        <p>Testni tahrirlash uchun guruhlar ro‘yxatini yuklang.</p>
      )}
      {!archive && !form && (
        <button
          disabled={busy || !groups}
          onClick={() => {
            setError("");
            setReview(null);
            setForm("new");
          }}
        >
          Yangi test
        </button>
      )}
      {form && groups && (
        <TestForm
          key={form}
          groups={groups}
          idLabel={testIdLabel}
          testId={form === "new" ? null : form}
          onClose={() => {
            setReview(null);
            setForm(null);
          }}
          onConflict={reload}
          onSaved={(id, numbers) => {
            setReview(numbers?.length ? { id, numbers } : null);
            setForm(null);
            reload();
          }}
        />
      )}
      {error && <p role="alert">{error}</p>}
      {!tests && !listFailed && <p>Testlar yuklanmoqda…</p>}
      {archive && tests?.length === 0 && (
        <p>Bu sahifada arxivlangan test yo‘q.</p>
      )}
      {listFailed && (
        <p role="alert">
          Testlar ro‘yxatini yangilab bo‘lmadi.{" "}
          <button onClick={reload}>Ro‘yxatni yangilash</button>
        </p>
      )}
      <ul>
        {tests?.map((test) => (
          <li key={test.id} style={{ overflowWrap: "anywhere" }}>
            <strong>{test.title}</strong> · {details(test)}
            <div>{entrySchedule(test.opensAt, test.closesAt)}</div>
            {questionCountLabel(test.questionCount)}
            {test.duration !== null && `, ${test.duration} daqiqa`}
            {test.timingMode === "full"
              ? ", to'liq vaqt"
              : ", qat'iy yakunlash"}{" "}
            (
            {listFailed && test.status === "published"
              ? "Holat yangilanmadi"
              : (phaseLabels[test.phase] ?? "Holatni tekshirib bo‘lmadi")}
            {archive && test.status === "cancelled" && " · Bekor qilingan"}){" "}
            {test.archivedAt && (
              <div>
                Arxivlangan vaqt — {new Date(test.archivedAt).toLocaleString()}
              </div>
            )}
            {test.cancelledAt && (
              <div>
                Bekor qilingan vaqt —{" "}
                {new Date(test.cancelledAt).toLocaleString()}
              </div>
            )}
            {archivedGroups.has(test.groupId) && <div>Guruh arxivda</div>}
            <div>Natija ko‘rinishi — {resultLabels[test.results]}</div>
            <div>Test turi — {kindLabels[test.testKind]}</div>
            <div>
              Javoblar tahlili — {analysisLabels[test.analysisMode]}
              {test.analysisOpenedAt &&
                (test.status === "cancelled"
                  ? " (avval ochilgan)"
                  : " (ochilgan)")}
            </div>
            <div>
              Yakuniy baholash tartibi — {scoreLabels[test.scorePolicy]}
            </div>
            {test.status === "draft" ? (
              <>
                <button
                  disabled={busy || !!form || !groups}
                  onClick={() => {
                    setError("");
                    setForm(test.id);
                  }}
                >
                  Tahrirlash
                </button>
                <button
                  disabled={busy || !!form || archivedGroups.has(test.groupId)}
                  onClick={() => act(test, "GET")}
                >
                  E'lon qilish
                </button>
                <button
                  disabled={busy || !!form}
                  onClick={() => act(test, "DELETE")}
                >
                  O'chirish
                </button>
              </>
            ) : (
              <>
                <button
                  onClick={() =>
                    setShownId(shownId === test.id ? null : test.id)
                  }
                >
                  Natijalar
                </button>
                <ScheduleHistory
                  key={test.revision}
                  testId={test.id}
                  revision={test.revision}
                  reload={reload}
                />
              </>
            )}
            {(archive ||
              test.phase === "finished" ||
              test.status === "cancelled") && (
              <button
                disabled={busy || !!form || listFailed}
                onClick={() => move(test)}
              >
                {archive ? "Arxivdan qaytarish" : "Arxivlash"}
              </button>
            )}
            {shownId === test.id && (
              <TestResults
                groupArchived={archivedGroups.has(test.groupId)}
                key={test.revision}
                testRevision={test.revision}
                archived={!!archive}
                onTestChanged={reload}
                testId={test.id}
                title={test.title}
                details={details(test)}
              />
            )}
            {!archive &&
              !archivedGroups.has(test.groupId) &&
              test.status === "published" && (
                <TestControls
                  identify={identify}
                  testId={test.id}
                  canClose={test.phase === "open" && !listFailed}
                  canFinish={!!test.canFinish && !listFailed}
                  revision={test.revision}
                  previousClose={test.closesAt}
                  window={
                    listFailed
                      ? undefined
                      : test.phase === "scheduled" || test.phase === "open"
                        ? test.phase
                        : ["closed", "finished", "unopened"].includes(
                              test.phase,
                            )
                          ? "closed"
                          : undefined
                  }
                  locked={!!test.analysisOpenedAt}
                  onDone={reload}
                />
              )}
          </li>
        ))}
      </ul>
      {archive && (
        <nav aria-label="Arxiv sahifalari">
          <button
            disabled={busy || !archive.length}
            onClick={() => showList(archive.slice(0, -1))}
          >
            Oldingi sahifa
          </button>
          <span> {archive.length + 1}-sahifa </span>
          <button
            disabled={busy || !nextPage}
            onClick={() => nextPage && showList([...archive, nextPage])}
          >
            Keyingi sahifa
          </button>
        </nav>
      )}
    </div>
  );
}

const titleError = "Test nomiga ko‘rinadigan matn kiriting.";

function TestForm({
  groups,
  idLabel,
  testId,
  onClose,
  onConflict,
  onSaved,
}: {
  groups: Group[];
  idLabel: (id: string) => string;
  testId: string | null;
  onClose: () => void;
  onConflict: () => void;
  onSaved: (id: string, review?: number[]) => void;
}) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [selected, setSelected] = useState<Selection[]>([]);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [copy, setCopy] = useState(false);
  const [selectedGroup, setSelectedGroup] = useState<string>();

  useEffect(() => {
    if (!dirty) return;
    function warn(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = true;
    }
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  useEffect(() => {
    if (!testId) return;
    let active = true;
    load<Draft>(`/api/teacher/test?id=${testId}&selected=1`)
      .then((draft) => {
        if (!active) return;
        setDraft(draft);
        setSelected(
          draft.questionIds.map((id) => ({
            id,
            version: draft.questionVersions[id],
          })),
        );
      })
      .catch(() => {
        if (active) setMessage("Ma'lumotlarni yuklab bo'lmadi");
      });
    return () => {
      active = false;
    };
  }, [testId]);

  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    if (
      copy &&
      !confirm(
        "Bu oynadagi o‘zgarishlar alohida qoralama sifatida saqlansinmi?",
      )
    )
      return;
    const edit = testId && !copy;
    const form = new FormData(event.currentTarget);
    const title = form.get("title");
    if (!hasVisibleText(title)) {
      setMessage(titleError);
      return;
    }
    const groupId = form.get("groupId");
    if (groupId && !groups.some((g) => g.id === groupId)) {
      setMessage(
        "Avvalgi guruh topilmadi. Guruhlarni yangilang, boshqa guruhni tanlang yoki tanlovni olib tashlang.",
      );
      return;
    }
    const iso = (name: string) => {
      const value = form.get(name);
      return value ? new Date(String(value)).toISOString() : "";
    };
    setBusy(true);
    setMessage("");
    try {
      const response = await api(
        edit ? `/api/teacher/test?id=${testId}` : "/api/teacher/tests",
        {
          method: edit ? "PUT" : "POST",
          headers: {
            "Content-Type": "application/json",
            ...(!edit && { "X-Draft-Request": requestId }),
          },
          body: JSON.stringify({
            revision: edit ? draft?.revision : undefined,
            title,
            groupId,
            duration: form.get("duration")
              ? Number(form.get("duration"))
              : null,
            opensAt: iso("opensAt"),
            closesAt: iso("closesAt"),
            timingMode: form.get("timingMode"),
            shuffleQuestions: form.has("shuffleQuestions"),
            shuffleOptions: form.has("shuffleOptions"),
            results: form.get("results"),
            testKind: form.get("testKind"),
            analysisMode: form.get("analysisMode"),
            scorePolicy: form.get("scorePolicy"),
            questionIds: selected.map((q) => q.id),
            questionVersions: Object.fromEntries(
              selected.map((q) => [q.id, q.version]),
            ),
          }),
        },
      );
      if (response.ok) {
        const saved = (await response.json()) as {
          id: string;
          review?: number[];
        };
        return onSaved(saved.id, saved.review);
      }
      const result = (await response.json()) as {
        error: string;
        code?: string;
        differences?: string[];
        review?: number[];
      };
      if (result.code === "DRAFT_CONFLICT") {
        // Avvalgi PUT saqlangan, lekin uning javobi yo‘lda yo‘qolgan bo‘lishi mumkin.
        if (testId && result.differences?.length === 0)
          return onSaved(testId, result.review);
        const changes = result.differences?.join(", ");
        setMessage(
          result.error +
            (changes ? ` Farq qiladigan joylar — ${changes}.` : ""),
        );
        // Alohida nusxa yangi amal. Aloqa uzilsa, shu amalning ID sini saqlaymiz.
        setRequestId(crypto.randomUUID());
        setCopy(true);
        onConflict();
      } else setMessage(result.error);
    } catch {
      setMessage("Server bilan bog'lanib bo'lmadi");
    }
    setBusy(false);
  }

  if (testId && !draft)
    return (
      <div>
        <p>{message || "Yuklanmoqda..."}</p>
        <button onClick={onClose}>Yopish</button>
      </div>
    );
  const groupId = selectedGroup ?? draft?.groupId ?? "";
  const groupIdLabel = idLabels([...groups.map((g) => g.id), groupId]);
  const missing =
    groupId && !groups.some((g) => g.id === groupId) ? groupId : "";

  return (
    <form
      onSubmit={submit}
      onChange={(event) => {
        // Qidiruv filtrlari qoralamaning tarkibiga kirmaydi.
        const field = event.target;
        if (
          (field instanceof HTMLInputElement ||
            field instanceof HTMLSelectElement) &&
          field.name
        )
          setDirty(true);
      }}
    >
      <fieldset disabled={busy} style={{ minWidth: 0 }}>
        <legend>
          Qoralama uchun faqat test nomi majburiy
          {testId && ` · Test ID ${idLabel(testId)}`}
        </legend>
        <input
          name="title"
          aria-label="Test nomi"
          placeholder="Test nomi"
          maxLength={100}
          defaultValue={hasVisibleText(draft?.title) ? draft.title : ""}
          onChange={(event) => {
            if (message === titleError && hasVisibleText(event.target.value))
              setMessage("");
          }}
          required
        />
        <label>
          Test turi{" "}
          <select name="testKind" defaultValue={draft?.testKind ?? "control"}>
            <option value="control">Nazorat</option>
            <option value="practice">Mashq</option>
          </select>
        </label>
        <p>
          Nazorat savollari test tugaguncha boshqa test tahlilida ochilmaydi.
          Mashq testlari bir-birining tahlilini cheklamaydi.
        </p>
        <select
          name="groupId"
          aria-label="Guruh"
          style={{ maxWidth: "100%" }}
          value={groupId}
          onChange={(e) => setSelectedGroup(e.target.value)}
        >
          <option value="">Guruhni tanlang</option>
          {missing && (
            <option value={missing}>
              ID {groupIdLabel(missing)} · Guruh nomi topilmadi
            </option>
          )}
          {groups.map((g) => (
            <option
              key={g.id}
              disabled={g.archived && g.id !== draft?.groupId}
              value={g.id}
            >
              {g.archived ? "Arxivda · " : ""}
              ID {groupIdLabel(g.id)} · {groupNameLabel(g.name)}
            </option>
          ))}
        </select>
        <label>
          {" "}
          Davomiyligi (daqiqa){" "}
          <input
            name="duration"
            type="number"
            min={1}
            max={300}
            defaultValue={draft?.duration ?? ""}
          />
        </label>
        <br />
        <label>
          Ochilish{" "}
          <input
            name="opensAt"
            type="datetime-local"
            defaultValue={toLocal(draft?.opensAt)}
          />
        </label>
        <label>
          {" "}
          Yopilish{" "}
          <input
            name="closesAt"
            type="datetime-local"
            defaultValue={toLocal(draft?.closesAt)}
          />
        </label>
        <br />
        <fieldset>
          <legend>Vaqt rejimi</legend>
          <label>
            <input
              type="radio"
              name="timingMode"
              value="fixed"
              defaultChecked={draft?.timingMode !== "full"}
            />{" "}
            Qat'iy yakunlash. Yopilish vaqtida oddiy urinishlar tugaydi. Kech
            kirgan o'quvchiga kamroq vaqt qoladi.
          </label>
          <br />
          <label>
            <input
              type="radio"
              name="timingMode"
              value="full"
              defaultChecked={draft?.timingMode === "full"}
            />{" "}
            To'liq vaqt berish. Yopilishgacha kirgan o'quvchi testni to'liq
            belgilangan vaqt davomida ishlaydi.
          </label>
        </fieldset>
        <label>
          <input
            name="shuffleQuestions"
            type="checkbox"
            defaultChecked={draft?.shuffleQuestions ?? true}
          />{" "}
          Savollarni aralashtirish
        </label>
        <br />
        <label>
          <input
            name="shuffleOptions"
            type="checkbox"
            defaultChecked={draft?.shuffleOptions ?? true}
          />{" "}
          Javob variantlarini aralashtirish
        </label>
        <br />
        <label>
          Natija ko'rinishi{" "}
          <select name="results" defaultValue={draft?.results ?? "afterAll"}>
            {Object.entries(resultLabels).map(([mode, label]) => (
              <option key={mode} value={mode}>
                {label}
              </option>
            ))}
          </select>
        </label>

        <fieldset>
          <legend>Javoblar tahlili</legend>
          <label>
            Tahlil rejimi{" "}
            <select
              name="analysisMode"
              defaultValue={draft?.analysisMode ?? "closed"}
            >
              {Object.entries(analysisLabels).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <p>
            Yopiq rejimda faqat ball ko‘rinadi. Xatolar rejimida o‘quvchi
            noto‘g‘ri va javobsiz savollarni, to‘liq tahlilda o‘z tanlovi va
            to‘g‘ri javoblarni ham ko‘radi.
          </p>
          <p>
            Tahlilni test tugagach natijalar oynasida alohida ochasiz.
            Ochilgach, testni qayta ochish va yangi ruxsat berish imkoni
            bo‘lmaydi. Test e’lon qilingach, rejimni o‘zgartirib bo‘lmaydi.
          </p>
        </fieldset>

        <fieldset>
          <legend>Yakuniy ballni hisoblash tartibi</legend>
          <label>
            <input
              type="radio"
              name="scorePolicy"
              value="best"
              defaultChecked={!draft || draft.scorePolicy === "best"}
            />{" "}
            {scoreLabels.best}. E’lon qilingan eng yuqori ball olinadi.
            Tenglikda birinchi olingan ball hisoblanadi.
          </label>
          <br />
          <label>
            <input
              type="radio"
              name="scorePolicy"
              value="latest"
              defaultChecked={draft?.scorePolicy === "latest"}
            />{" "}
            {scoreLabels.latest}. Har bir yangi e’lon qilingan ball oldingisini
            almashtiradi.
          </label>
          <p>Test e’lon qilingach, bu tartibni o‘zgartirib bo‘lmaydi.</p>
        </fieldset>

        <DraftQuestions
          initial={draft ? draft.selected : []}
          selected={selected}
          onChange={(next) => {
            setSelected(next);
            setDirty(true);
          }}
        />
        {message && <p role="alert">{message}</p>}
        {copy && (
          <p>
            Kiritgan o‘zgarishlaringiz hozircha shu oynada. Ularni alohida
            qoralama qilib saqlashingiz yoki oynani yopib, ro‘yxatdan
            yangilangan testni tekshirishingiz mumkin.
          </p>
        )}
        <button disabled={busy}>
          {busy
            ? "Saqlanmoqda..."
            : copy
              ? "Alohida nusxa saqlash"
              : "Qoralama saqlash"}
        </button>
        <button
          type="button"
          onClick={() => {
            if (
              !dirty ||
              confirm("Saqlanmagan o'zgarishlar yo'qoladi. Yopilsinmi?")
            )
              onClose();
          }}
        >
          Yopish
        </button>
      </fieldset>
    </form>
  );
}
