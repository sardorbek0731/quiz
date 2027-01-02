import {
  useActionState,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { signOut } from "firebase/auth";
import { flushSync } from "react-dom";
import type { Result } from "../../shared/scorePolicy";
import { groupLabels } from "../../shared/testIdentity";
import { creationRequest } from "../../shared/creationRequest";
import { api } from "../../shared/api";
import { auth } from "../../shared/firebase";
import { useAuth } from "../auth/authContext";
import { StudentTests, type StudentTest } from "./StudentTests";
import { watchStudentDashboard, type StudentGroup } from "./studentDashboard";
import { StudentResult } from "./StudentResult";
import { TakeTest, type Attempt } from "./TakeTest";
import { testWindow } from "./testWindow";
import { leaveTracker } from "./leaveTracker";
import { answerStorage, pruneAnswers } from "./answerStorage";
import { pendingAnswers } from "./pendingAnswers";
import { ChangePassword } from "../auth/ChangePassword";

export function StudentPage() {
  const { user } = useAuth();
  return user && <StudentSession key={user.uid} uid={user.uid} />;
}

function StudentSession({ uid }: { uid: string }) {
  const [access] = useState(() => testWindow(uid));
  const [tracker] = useState(() => leaveTracker(uid));
  useEffect(() => tracker.watch(), [tracker]);
  const [panel, setPanel] = useState(0);
  const [selected, setSelected] = useState<{
    data: (Attempt & { buffer: ReturnType<typeof pendingAnswers> }) | Result;
    details: string;
  } | null>(null);
  useEffect(() => {
    pruneAnswers();
    function hide(event: PageTransitionEvent) {
      if (!access.held()) return;
      access.release();
      // Keshdan qaytganda eski taymer va yuborish navbati ishga tushmasin.
      if (event.persisted)
        flushSync(() => {
          setSelected(null);
          setPanel((n) => n + 1);
        });
    }
    window.addEventListener("pagehide", hide);
    return () => {
      window.removeEventListener("pagehide", hide);
      access.release();
    };
  }, [access]);
  useEffect(() => {
    if (!selected || "finished" in selected.data) access.release();
  }, [access, selected]);
  // Profil yangilanganda TakeTest taymeri qayta boshlanmasin.
  const finish = useCallback((result: Result) => {
    setSelected((current) =>
      current &&
      current.data.testId === result.testId &&
      current.data.attemptId === result.attemptId
        ? { ...current, data: result }
        : current,
    );
  }, []);

  if (selected) {
    const { data, details } = selected;
    return "finished" in data ? (
      <StudentResult
        key={data.attemptId}
        initial={data}
        details={details}
        onBack={() => setSelected(null)}
      />
    ) : (
      <TakeTest
        tracker={tracker}
        key={data.attemptId}
        buffer={data.buffer}
        attempt={data}
        details={details}
        onExit={() => setSelected(null)}
        onStopped={access.release}
        onFinish={finish}
      />
    );
  }

  return (
    <Dashboard
      key={panel}
      access={access}
      onStart={(data, details) => {
        if ("finished" in data) {
          const storage = answerStorage(data, uid);
          data = { ...data, ...storage.complete() };
          setSelected({ data, details });
        } else {
          const buffer = pendingAnswers(data, uid);
          buffer.persist();
          setSelected({ data: { ...data, buffer }, details });
        }
      }}
    />
  );
}

function Dashboard({
  access,
  onStart,
}: {
  access: ReturnType<typeof testWindow>;
  onStart: (data: Attempt | Result, details: string) => void;
}) {
  const { profile, user } = useAuth();
  const [groups, setGroups] = useState<StudentGroup[] | null>(null);
  const [tests, setTests] = useState<StudentTest[] | null>(null);
  const [loadError, setLoadError] = useState("");
  const dashboard = useRef<ReturnType<typeof watchStudentDashboard> | null>(
    null,
  );
  const groupIds = groups?.map((g) => g.id) ?? [];
  const groupLabel = groupLabels(groupIds);

  useEffect(() => {
    const panel = watchStudentDashboard<StudentTest>(
      api,
      (groups, tests, failedGroups) => {
        setGroups(groups);
        if (tests !== undefined) setTests(tests);
        if (failedGroups?.length) {
          const label = groupLabels(groups.map((g) => g.id));
          const missing = groups
            .filter((g) => failedGroups.includes(g.id))
            .map((g) => label(g.id, g.name));
          setLoadError(
            `${missing.join(", ")} uchun testlarni yuklab bo‘lmadi. «Testlarni yangilash» orqali qayta urining.`,
          );
        } else {
          setLoadError(
            tests === null
              ? "Testlarni yuklab bo‘lmadi. Ro‘yxatni yangilang."
              : "",
          );
        }
      },
      (offline) =>
        setLoadError(
          offline
            ? "Internet uzildi. Ulanish tiklanganda testlar holati tekshiriladi."
            : "Guruhlar va testlarni yangilab bo‘lmadi. Qayta urinib ko‘ring.",
        ),
    );
    dashboard.current = panel;
    return () => {
      panel.stop();
      dashboard.current = null;
    };
  }, []);

  useEffect(() => {
    dashboard.current?.changed(profile?.membershipRevision);
  }, [profile?.membershipRevision]);

  const [message, formAction, pending] = useActionState(
    async (_error: string, formData: FormData) => {
      try {
        if (!user || auth.currentUser !== user) return "Tizimga qayta kiring.";
        const code = String(formData.get("code") ?? "")
          .trim()
          .toUpperCase();
        if (!/^[A-Z2-9]{6}$/.test(code)) return "Guruh kodi noto‘g‘ri.";
        const action = creationRequest("join:" + user.uid + ":" + code, true);
        const response = await api("/api/student/groups", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ code, requestId: action.requestId }),
          signal: AbortSignal.timeout(15000),
        });
        if (!response.ok) {
          const data = (await response.json()) as { error: string };
          if (response.status === 409 || response.status === 400)
            action.finish();
          return data.error;
        }
        const { status, membershipRevision } = await response.json();
        if (status !== "approved" && status !== "pending") throw Error();
        action.finish();
        dashboard.current?.changed(membershipRevision);
        return status === "approved"
          ? "Siz guruhga a’zosiz."
          : "Ariza qabul qilingan. O‘qituvchi tasdig‘i kutilmoqda.";
      } catch {
        return "Ariza tasdiqlanmadi. Shu kod bilan qayta urining.";
      }
    },
    "",
  );

  return (
    <div>
      <h1>O'quvchi paneli</h1>
      <p>{profile?.name}</p>

      <form action={formAction}>
        <input name="code" placeholder="Guruh kodi" maxLength={6} required />
        <button disabled={pending}>
          {pending ? "Kutilmoqda..." : "Guruhga yozilish"}
        </button>
      </form>
      {message && <p role="status">{message}</p>}

      <h2>Guruhlarim</h2>
      <button onClick={() => dashboard.current?.refresh()}>Yangilash</button>
      {!groups && !loadError && <p>Yuklanmoqda...</p>}
      {groups?.length === 0 && <p>Siz hali hech bir guruhda emassiz</p>}
      <ul>
        {groups?.map((group) => (
          <li key={group.id} style={{ overflowWrap: "anywhere" }}>
            {groupLabel(group.id, group.name)} ·{" "}
            {group.archived
              ? "Arxivlangan"
              : group.status === "approved"
                ? "Tasdiqlangan ✅"
                : "Kutilmoqda ⏳"}
          </li>
        ))}
      </ul>

      <StudentTests
        access={access}
        groupIds={groupIds}
        tests={tests}
        setTests={setTests}
        loadError={loadError}
        onRefresh={() => dashboard.current?.refresh(true)}
        onStart={onStart}
      />

      <ChangePassword />

      <button onClick={() => signOut(auth)}>Chiqish</button>
    </div>
  );
}
