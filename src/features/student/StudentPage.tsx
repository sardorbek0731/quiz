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
import { api } from "../../shared/api";
import { auth } from "../../shared/firebase";
import { useAuth } from "../auth/authContext";
import { StudentTests, type StudentTest } from "./StudentTests";
import { watchStudentDashboard, type StudentGroup } from "./studentDashboard";
import { StudentResult } from "./StudentResult";
import { TakeTest, type Attempt } from "./TakeTest";
import { testWindow } from "./testWindow";
import { ChangePassword } from "../auth/ChangePassword";

export function StudentPage() {
  const { user } = useAuth();
  return user && <StudentSession key={user.uid} uid={user.uid} />;
}

function StudentSession({ uid }: { uid: string }) {
  const [access] = useState(() => testWindow(uid));
  const [panel, setPanel] = useState(0);
  const [selected, setSelected] = useState<{
    data: Attempt | Result;
    details: string;
  } | null>(null);
  useEffect(() => {
    function hide(event: PageTransitionEvent) {
      if (!access.held()) return;
      access.release();
      // Keshdan qaytganda eski taymer va yuborish navbati ishga tushmasin.
      // Tasdiqlanmagan tanlovlar oynaning sessiyasida qoladi.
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
        key={data.attemptId}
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
      onStart={(data, details) => setSelected({ data, details })}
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
  const { profile } = useAuth();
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
      (groups, tests) => {
        setGroups(groups);
        if (tests === null) {
          const approved = new Set(
            groups.filter((g) => g.status === "approved").map((g) => g.id),
          );
          setTests(
            (old) => old?.filter((test) => approved.has(test.groupId)) ?? null,
          );
          setLoadError("Testlarni yuklab bo'lmadi. Ro‘yxatni yangilang.");
        } else {
          if (tests) setTests(tests);
          setLoadError("");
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

  const [error, formAction, pending] = useActionState(
    async (_error: string, formData: FormData) => {
      try {
        const response = await api("/api/student/groups", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ code: formData.get("code") }),
        });
        if (!response.ok) {
          const data = (await response.json()) as { error: string };
          return data.error;
        }
        const { membershipRevision } = await response.json();
        dashboard.current?.changed(membershipRevision);
        return "";
      } catch {
        return "Server bilan bog'lanib bo'lmadi";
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
      {error && <p>{error}</p>}

      <h2>Guruhlarim</h2>
      <button onClick={() => dashboard.current?.refresh()}>Yangilash</button>
      {!groups && !loadError && <p>Yuklanmoqda...</p>}
      {groups?.length === 0 && <p>Siz hali hech bir guruhda emassiz</p>}
      <ul>
        {groups?.map((group) => (
          <li key={group.id} style={{ overflowWrap: "anywhere" }}>
            {groupLabel(group.id, group.name)} ·{" "}
            {group.status === "approved" ? "Tasdiqlangan ✅" : "Kutilmoqda ⏳"}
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
