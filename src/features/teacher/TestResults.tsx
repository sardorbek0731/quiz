import { useEffect, useRef, useState, type SubmitEvent } from "react";
import { api } from "../../shared/api";
import {
  PermissionControls,
  type Permission,
  type PermissionSummary,
} from "./PermissionControls";
import {
  scoreLabels,
  type ScorePolicy,
  type PublishedGrade,
} from "../../shared/scorePolicy";
import { AnswerKey } from "./AnswerKey";
import { ReleaseHistory } from "../../shared/ResultHistory";
import { AttemptHistory } from "../../shared/AttemptHistory";
import { StudentAnswers } from "./StudentAnswers";
import { analysisLabels, type AnalysisMode } from "../../shared/analysisMode";
import { AnalysisConflicts, type Conflict } from "./QuestionUsage";

interface ManualReview {
  groupSize: number;
  absent: number;
  removed: number;
  graded: number;
  active: number;
  ungraded: number;
  pending: number;
  reason: string | null;
  revision: string | null;
}

interface Results {
  permissionSnapshot?: string;
  nextExpiry?: number;
  pagination?: { size: number; total: number; more: string[] };
  analysis: {
    conflicts: Conflict[];
    mode: AnalysisMode;
    openedAt?: string;
    reason: string | null;
    revision: string | null;
  };
  scorePolicy: ScorePolicy;
  canPublish: boolean;
  cancelled: boolean;
  archived?: boolean;
  cancelledAt?: string;
  cancelReason?: string;
  gradingDeferred: boolean;
  manual?: ManualReview;
  students: {
    uid: string;
    attemptId?: string;
    membershipId?: string;
    timeRevision?: number;
    name: string;
    login?: string;
    profileUnavailable?: boolean;
    state:
      | "notStarted"
      | "active"
      | "expired"
      | "submitted"
      | "ungraded"
      | "cancelled";
    needsGradeReview?: boolean;
    released?: boolean;
    releaseUnavailable?: boolean;
    score: number | null;
    total: number | null;
    historyCount: number;
    finalResult: PublishedGrade | null;
    finalUnavailable?: boolean;
    permission?: PermissionSummary;
    permissionRevision?: string;
    canGrant?: Permission["type"];
    leaves: number;
    exits: number;
    removed: boolean;
  }[];
}

type Student = Results["students"][number];
type PermissionUpdate = {
  permission: PermissionSummary;
  permissionRevision: string;
  canGrant?: Student["canGrant"];
  checkedAt: number;
};

const labels = {
  notStarted: "Boshlamagan",
  active: "Ishlayapti",
  cancelled: "Urinish bekor qilingan",
  expired: "Vaqti tugagan, tekshirilmagan",
  submitted: "Yakunlagan",
  ungraded: "Ballni tekshirish kerak",
};

function ResultCounts({ review }: { review: ManualReview }) {
  return (
    <ul>
      <li>Guruhdagi o‘quvchilar — {review.groupSize}</li>
      <li>Baholangan — {review.graded}</li>
      <li>Ishlayotgan — {review.active}</li>
      <li>Baholashni kutayotgan — {review.ungraded}</li>
      <li>Qatnashmagan — {review.absent}</li>
      {review.removed > 0 && (
        <li>
          Urinishlardan {review.removed} tasi guruhdan chiqarilgan o‘quvchilarga
          tegishli.
        </li>
      )}
      <li>
        <strong>E’lon qilinadigan natijalar — {review.pending}</strong>
      </li>
    </ul>
  );
}

function ManualRelease({
  title,
  details,
  review,
  enabled,
  onPublish,
}: {
  title: string;
  details: string;
  review: ManualReview;
  enabled: boolean;
  onPublish: (revision: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const { revision, pending } = review;
  return (
    <section>
      <h3>Natijalarni e’lon qilish</h3>
      <ResultCounts review={review} />
      {review.reason && <p role="status">{review.reason}</p>}
      <button
        disabled={!enabled || !revision}
        onClick={() => dialog.current?.showModal()}
      >
        Natijalarni e’lon qilish
      </button>
      <dialog ref={dialog} aria-label="Natijalarni e’lon qilishni tasdiqlash">
        <h3>“{title}” natijalarini e’lon qilish</h3>
        <p>{details}</p>
        <ResultCounts review={review} />
        <p>Test bekor qilinmaguncha e’lon qilingan natijalar ochiq qoladi.</p>
        <p>Keyingi urinishlar alohida tasdiq talab qiladi.</p>
        <button onClick={() => dialog.current?.close()}>
          Bekor qilish
        </button>{" "}
        <button
          disabled={!enabled || !revision}
          onClick={() => {
            dialog.current?.close();
            if (revision && enabled) onPublish(revision);
          }}
        >
          {pending} ta natijani e’lon qilish
        </button>
      </dialog>
    </section>
  );
}

function AnalysisRelease({
  analysis,
  title,
  details,
  busy,
  onOpen,
}: {
  analysis: Results["analysis"];
  title: string;
  details: string;
  busy: boolean;
  onOpen: (revision: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const { mode, revision, reason, openedAt } = analysis;
  if (mode === "closed") return <p>Javoblar tahlili yopiq.</p>;
  return (
    <section>
      <h3>Javoblar tahlili · {analysisLabels[mode]}</h3>
      {openedAt ? (
        <p>
          Tahlil ochilgan — {new Date(openedAt).toLocaleString()}. Yangi ruxsat
          berib bo‘lmaydi.
        </p>
      ) : (
        <>
          {reason && <p role="status">{reason}</p>}
          <AnalysisConflicts conflicts={analysis.conflicts} />
          <button
            type="button"
            disabled={!revision || busy}
            onClick={() => dialog.current?.showModal()}
          >
            Tahlilni ochish
          </button>
          <dialog ref={dialog} aria-label="Tahlilni ochishni tasdiqlash">
            <h3>
              “{title}” · {analysisLabels[mode]}
            </h3>
            <p>{details}</p>
            <p>
              {mode === "full"
                ? "O‘quvchilar o‘z javoblari va to‘g‘ri variantlarni ko‘radi."
                : "O‘quvchilar noto‘g‘ri va javobsiz qolgan savollarni ko‘radi."}{" "}
              Tahlil faqat bali e’lon qilingan urinishlarga ochiladi. Joriy ball
              keyinroq e’lon qilinsa, uning tahlili ham o‘sha paytda ko‘rinadi.
            </p>
            <p>
              <strong>Bu amalni qaytarib bo‘lmaydi.</strong> Keyin testni qayta
              ocha olmaysiz, kechikib topshirish yoki qayta ishlashga ruxsat
              bera olmaysiz. Shu savollar qatnashgan boshqa yopiq nazorat
              testlarini qayta ochish va ularga yangi ruxsat berish ham
              cheklanadi.
            </p>
            <button type="button" onClick={() => dialog.current?.close()}>
              Bekor qilish
            </button>
            <button
              type="button"
              disabled={!revision || busy}
              onClick={() => {
                dialog.current?.close();
                if (revision && !busy) onOpen(revision);
              }}
            >
              Tasdiqlash va tahlilni ochish
            </button>
          </dialog>
        </>
      )}
    </section>
  );
}

export function TestResults({
  groupArchived,
  archived,
  testRevision,
  testId,
  title,
  details,
  onTestChanged,
}: {
  testId: string;
  testRevision: string;
  archived: boolean;
  groupArchived: boolean;
  title: string;
  details: string;
  onTestChanged: () => void;
}) {
  const [data, setData] = useState<Results | null>(null);
  const inArchive = archived || data?.archived;
  const [page, setPage] = useState(0);
  const [version, setVersion] = useState(0);
  const currentVersion = useRef(0);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [showKey, setShowKey] = useState(false);
  const [answersFor, setAnswersFor] = useState<string | null>(null);
  const url = `/api/teacher/results?testId=${testId}`;
  const analysisUrl = `/api/teacher/analysis?testId=${testId}`;
  const timeUrl = `/api/teacher/time?testId=${testId}&studentId=`;
  const pagination = data?.pagination;
  const start = pagination ? page * pagination.size : 0;
  const visible = pagination
    ? data?.students.slice(start, start + pagination.size)
    : data?.students;
  const reload = () => {
    setPage(0);
    setAnswersFor(null);
    setError("");
    setData(null);
    setVersion(++currentVersion.current);
  };

  useEffect(() => {
    let active = true;
    api(url + "&summary=1&confirmRelease=1", { method: "POST" })
      .then(async (response) => {
        if (!response.ok) throw new Error();
        const result = await response.json();
        if (!active) return;
        // Hisobotning o‘zi afterAll natijalarini e’lon qilib, test
        // versiyasini yangilashi mumkin. Eski ro‘yxat bilan amal qilmaymiz.
        if (result.testRevision && result.testRevision !== testRevision)
          return onTestChanged();
        setData(result);
      })
      .catch(() => {
        if (active) setError("Natijalarni yuklab bo'lmadi");
      });
    return () => {
      active = false;
    };
  }, [url, version, testRevision, onTestChanged]);

  async function changePage(index: number) {
    if (
      busy ||
      !data ||
      !pagination ||
      index < 0 ||
      index > pagination.more.length
    )
      return;
    setError("");
    setAnswersFor(null);
    // Qaytishda server tasdiqlagan ruxsatni eski sahifa bilan almashtirmaymiz.
    if (index * pagination.size < data.students.length) {
      setPage(index);
      return;
    }
    if (index !== page + 1) return;
    setBusy(true);
    try {
      const response = await api(url + "&summary=1&page=1", {
        headers: {
          "X-Results-Page": encodeURIComponent(pagination.more[index - 1]),
        },
        cache: "no-store",
      });
      if (!response.ok) {
        if (version !== currentVersion.current) return;
        if ([403, 404, 412].includes(response.status)) {
          setData(null);
          setError("Hisobot eskirgan. Natijalarni yangilang.");
          return;
        }
        throw new Error();
      }
      const next = (await response.json()) as Pick<Results, "students">;
      if (version !== currentVersion.current) return;
      const remaining = pagination.total - data.students.length;
      if (next.students.length !== Math.min(pagination.size, remaining))
        throw new Error();
      setData({ ...data, students: [...data.students, ...next.students] });
      setPage(index);
    } catch {
      if (version === currentVersion.current)
        setError("Sahifani yuklab bo‘lmadi. Qayta urinib ko‘ring.");
    } finally {
      setBusy(false);
    }
  }

  async function post(
    path: string,
    body?: unknown,
    attemptId?: string,
    student?: Student,
  ) {
    if (busy) return;
    const snapshot =
      student && !student.removed ? data?.permissionSnapshot : undefined;
    setBusy(true);
    setError("");
    try {
      const response = await api(path, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(attemptId && { "X-Attempt-Id": attemptId }),
          ...(snapshot && { "X-Results-Snapshot": snapshot }),
          ...(student?.membershipId && {
            "X-Membership-Id": student.membershipId,
          }),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      if (!response.ok) {
        if (student && [404, 409, 412].includes(response.status)) reload();
        else if (
          path === url ||
          path === analysisUrl ||
          response.status === 412
        )
          setData(null);
        setError(((await response.json()) as { error: string }).error);
        return;
      }
      if (data && student && snapshot) {
        const result = (await response.json().catch(() => null)) as {
          update?: PermissionUpdate;
        } | null;
        const update = result?.update;
        // Kalitni saqlash ham hisobotni yangilashi mumkin. Eski javob bilan
        // yangi hisobotni almashtirmaymiz.
        if (
          update?.permissionRevision &&
          update.permission?.permissionId &&
          Number.isFinite(update.checkedAt) &&
          version === currentVersion.current &&
          (data.nextExpiry === undefined ||
            update.checkedAt < data.nextExpiry) &&
          !data.students.some(
            (s) =>
              s !== student &&
              s.permission?.status === "available" &&
              Date.parse(s.permission.expiresAt) <= update.checkedAt,
          )
        ) {
          const { permission, permissionRevision, canGrant } = update;
          setData({
            ...data,
            students: data.students.map((s) =>
              s === student
                ? { ...s, permission, permissionRevision, canGrant }
                : s,
            ),
          });
          return;
        }
      }
      if (path === analysisUrl || path.startsWith(timeUrl)) onTestChanged();
      reload();
    } catch {
      if (student) reload();
      else if (path === url || path === analysisUrl) setData(null);
      setError("Server bilan bog'lanib bo'lmadi. Natijalarni yangilang.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <button disabled={busy} onClick={reload}>
        Yangilash
      </button>
      {inArchive && (
        <p>
          Arxivdagi hisobotni faqat ko‘rish mumkin. O‘zgartirish uchun testni
          arxivdan qaytaring.
        </p>
      )}
      {data?.gradingDeferred && (
        <p role="status">
          Ayrim urinishlarni baholab bo‘lmadi. Birozdan so‘ng natijalarni
          yangilang.
        </p>
      )}
      {data?.cancelled && (
        <section aria-label="Bekor qilish tafsilotlari">
          <strong>
            Test bekor qilingan
            {data.cancelledAt &&
              " — " + new Date(data.cancelledAt).toLocaleString()}
            .
          </strong>
          <p>
            {data.cancelReason
              ? "Sabab — " + data.cancelReason
              : "Bekor qilish sababi qayd etilmagan."}
          </p>
          {!data.cancelledAt && (
            <p role="status">
              Bekor qilish vaqti noma’lum. Faqat tasdiqlangan e’lonlar hisobga
              olindi.
            </p>
          )}
          <p>
            Bu tarixiy hisobot. O‘quvchilarga test, baholar va tahlil yopilgan.
            Yangi natijalar e’lon qilinmaydi.
          </p>
          {data.analysis.openedAt && (
            <p>
              Tahlil avval ochilgan —{" "}
              {new Date(data.analysis.openedAt).toLocaleString()}.
            </p>
          )}
        </section>
      )}
      {data && (
        <p>
          Yakuniy ball — {scoreLabels[data.scorePolicy]}. Faqat e’lon qilingan
          urinishlar hisobga olinadi.
        </p>
      )}
      {data?.manual && !inArchive && !data.cancelled && (
        <ManualRelease
          title={title}
          details={details}
          review={data.manual}
          enabled={data.canPublish && !busy}
          onPublish={(revision) => post(url, { revision })}
        />
      )}
      {data && !inArchive && !data.cancelled && (
        <AnalysisRelease
          title={title}
          details={details}
          analysis={data.analysis}
          busy={busy}
          onOpen={(revision) =>
            post(analysisUrl, { mode: data.analysis.mode, revision })
          }
        />
      )}
      {data && <ReleaseHistory key={version} testId={testId} />}
      <button onClick={() => setShowKey(!showKey)}>Javoblar kaliti</button>
      {showKey && <AnswerKey testId={testId} onSaved={reload} />}
      {error && <p role="alert">{error}</p>}
      {!data && !error && <p>Yuklanmoqda...</p>}
      {pagination && (
        <nav aria-label="Natijalar sahifalari">
          <button
            type="button"
            disabled={busy || page === 0}
            onClick={() => changePage(page - 1)}
          >
            Oldingi
          </button>{" "}
          <span aria-live="polite">
            {start + 1}–{Math.min(start + pagination.size, pagination.total)} /{" "}
            {pagination.total}
          </span>{" "}
          <button
            type="button"
            disabled={busy || page === pagination.more.length}
            onClick={() => changePage(page + 1)}
          >
            Keyingi
          </button>
        </nav>
      )}
      <ul>
        {data &&
          visible?.map((s) => (
            <li key={s.uid}>
              {s.name} {s.login && `(${s.login})`}
              {s.profileUnavailable && ` (profil tasdiqlanmadi · ${s.uid})`}
              {s.removed && " (guruhdan chiqarilgan)"}:{" "}
              {s.state === "submitted"
                ? `Oxirgi urinish — ${s.score} / ${s.total}`
                : labels[s.state]}
              {s.needsGradeReview &&
                " · Baholash uchun urinishni tekshirish kerak."}
              {s.releaseUnavailable
                ? " (e’lon holatini tekshirib bo‘lmadi)"
                : s.released !== undefined &&
                  (s.released
                    ? data.cancelled
                      ? " (avval e’lon qilingan)"
                      : " (e’lon qilingan)"
                    : " (e’lon qilinmagan)")}
              {s.leaves > 0 && `, oyna yashirildi: ${s.leaves} marta`}
              {s.exits > 0 && `, «Orqaga» orqali chiqdi: ${s.exits} marta`}{" "}
              {s.finalUnavailable ? (
                <div role="status">
                  Yakuniy ballni tekshirib bo‘lmadi. Natijalarni yangilang.
                </div>
              ) : s.finalResult ? (
                <div>
                  <strong>
                    {data.cancelled ? "Avvalgi yakuniy ball" : "Yakuniy ball"} —{" "}
                    {s.finalResult.score} / {s.finalResult.total}
                  </strong>
                  {s.finalResult.attemptId !== s.attemptId &&
                    " (avvalgi urinish)"}
                </div>
              ) : (
                !data.cancelled &&
                s.state === "submitted" && (
                  <div>Yakuniy ball hali e’lon qilinmagan.</div>
                )
              )}
              <PermissionControls
                key={
                  (s.membershipId ?? "legacy") +
                  ":" +
                  (s.permissionRevision ?? "none")
                }
                permission={s.permission}
                testId={testId}
                studentId={s.uid}
                revision={s.permissionRevision}
                canGrant={groupArchived ? undefined : s.canGrant}
                enabled={
                  !inArchive &&
                  !data.cancelled &&
                  (!s.removed || s.permission?.status === "available")
                }
                busy={busy}
                onSave={(body) =>
                  post(
                    `${url}&studentId=${s.uid}`,
                    body,
                    s.attemptId ?? "none",
                    s,
                  )
                }
              />
              {!inArchive &&
                !data.cancelled &&
                !s.removed &&
                s.timeRevision !== undefined &&
                (s.state === "active" || s.state === "expired") && (
                  <AddTime
                    onAdd={(minutes) =>
                      post(
                        timeUrl + s.uid,
                        { minutes, timeRevision: s.timeRevision },
                        s.attemptId,
                      )
                    }
                  />
                )}
              {s.historyCount > 0 && (
                <AttemptHistory
                  key={s.attemptId ?? "none"}
                  testId={testId}
                  attemptId={s.attemptId ?? "none"}
                  studentId={s.uid}
                />
              )}
              {s.state === "submitted" && (
                <button
                  onClick={() =>
                    setAnswersFor(answersFor === s.uid ? null : s.uid)
                  }
                >
                  Javoblar
                </button>
              )}
              {answersFor === s.uid && s.attemptId && (
                <StudentAnswers
                  key={s.attemptId}
                  attemptId={s.attemptId}
                  testId={testId}
                  studentId={s.uid}
                />
              )}
            </li>
          ))}
      </ul>
    </div>
  );
}

function AddTime({ onAdd }: { onAdd: (minutes: number) => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const minutes = Number(new FormData(event.currentTarget).get("minutes"));
    setBusy(true);
    await onAdd(minutes);
    setBusy(false);
    setOpen(false);
  }

  if (!open)
    return <button onClick={() => setOpen(true)}>Vaqt qo'shish</button>;

  return (
    <form onSubmit={submit} style={{ display: "inline" }}>
      <input
        name="minutes"
        type="number"
        min={1}
        max={180}
        placeholder="Necha daqiqa?"
        required
        autoFocus
      />
      <button disabled={busy}>Qo'shish</button>
      <button type="button" onClick={() => setOpen(false)}>
        Bekor
      </button>
    </form>
  );
}
