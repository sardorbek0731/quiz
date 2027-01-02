import { prepareSearch } from "./bankSearch";
import {
  session,
  syncSession,
  SessionRejected,
  AuthUnavailable,
  getAdmin,
  getUser,
  type Env,
} from "./auth";
import { deleteGroup } from "./groupDeletion";
import { createGroup, listGroups, updateGroup } from "./groups";
import { type ServiceEnv } from "./google";
import { createTeacher } from "./users";
import { registerStudent } from "./students";
import { handleMembers } from "./members";
import { handleStudentGroups } from "./studentGroups";
import {
  createQuestion,
  checkQuestionDeletion,
  deleteQuestion,
  listQuestions,
  questionHistory,
  prepareQuestionIndex,
} from "./questions";
import { createTest, handleTest, listTests } from "./tests";
import { listStudentTests } from "./studentTests";
import { recordResultView } from "./resultViews";
import { saveAnswer, startAttempt, finishAttempt } from "./attempts";
import { handleResults } from "./results";
import { permissionHistory } from "./permissionHistory";
import { recordLeave } from "./flags";
import { handleUsers } from "./adminUsers";
import { handleKey } from "./answerKey";
import { addTime } from "./extraTime";
import { controlTest } from "./testControl";
import { scheduleHistory } from "./scheduleHistory";
import { studentAnswers } from "./studentAnswers";
import { attemptHistory } from "./attemptHistory";
import { openAnalysis } from "./analysisRelease";
import { studentAnalysis } from "./studentAnalysis";
import { runGrading } from "./grading";
import { resumeRegrading } from "./regrading";

type RateLimit = {
  limit(options: { key: string }): Promise<{ success: boolean }>;
};
type Limits = {
  JOIN_LIMIT: RateLimit;
  REGISTER_IP: RateLimit;
  REGISTER_LOGIN: RateLimit;
};

const tooMany = () =>
  Response.json(
    { error: "Urinishlar juda ko'p, 1 daqiqadan keyin qayta urinib ko'ring" },
    { status: 429, headers: { "Retry-After": "60" } },
  );

async function route(
  request: Request,
  env: Env & ServiceEnv & Limits,
): Promise<Response> {
  const { pathname, searchParams } = new URL(request.url);

  if (pathname === "/api/session" && request.method === "POST")
    return syncSession(request, env);

  if (pathname === "/api/session" && request.method === "GET") {
    const current = await session(request, env);
    return new Response(null, {
      status: current ? 204 : 401,
      headers: { "Cache-Control": "no-store" },
    });
  }

  if (pathname === "/api/health") {
    return Response.json({ ok: true });
  }

  if (pathname === "/api/admin/teachers" && request.method === "POST") {
    if (!(await getAdmin(request, env))) {
      return Response.json({ error: "Ruxsat yo'q" }, { status: 401 });
    }
    return createTeacher(request, env);
  }

  if (pathname === "/api/teacher/groups") {
    const teacher = await getUser(request, env, "teacher");
    if (!teacher) {
      return Response.json({ error: "Ruxsat yo'q" }, { status: 401 });
    }
    if (request.method === "GET") return listGroups(env, teacher.uid);
    if (request.method === "POST")
      return createGroup(request, env, teacher.uid);
  }

  if (pathname === "/api/register" && request.method === "POST") {
    const ip = request.headers.get("CF-Connecting-IP") ?? "local";
    const { success } = await env.REGISTER_IP.limit({ key: ip });
    if (!success) return tooMany();
    const check = async (limit: RateLimit, key: string) =>
      (await limit.limit({ key })).success ? undefined : tooMany();
    return registerStudent(request, env, {
      login: (login) => check(env.REGISTER_LOGIN, ip + ":" + login),
      invalidInvite: () => check(env.JOIN_LIMIT, "invalid:" + ip),
    });
  }

  if (pathname === "/api/teacher/members") {
    const teacher = await getUser(request, env, "teacher");
    if (!teacher) {
      return Response.json({ error: "Ruxsat yo'q" }, { status: 401 });
    }
    return handleMembers(request, env, teacher.uid);
  }

  if (pathname === "/api/student/groups") {
    const student = await getUser(request, env, "student");
    if (!student) {
      return Response.json({ error: "Ruxsat yo'q" }, { status: 401 });
    }
    if (request.method === "POST") {
      const { success } = await env.JOIN_LIMIT.limit({
        key: `join:${student.uid}`,
      });
      if (!success) return tooMany();
    }
    return handleStudentGroups(
      request,
      { ...env, attemptSession: student.attemptSession },
      student.uid,
    );
  }

  if (pathname === "/api/teacher/questions") {
    const teacher = await getUser(request, env, "teacher");
    if (!teacher) {
      return Response.json({ error: "Ruxsat yo'q" }, { status: 401 });
    }
    if (request.method === "GET") {
      const params = new URL(request.url).searchParams;
      if (params.has("deletion"))
        return checkQuestionDeletion(request, env, teacher.uid);
      if (params.has("history"))
        return questionHistory(request, env, teacher.uid);
      return listQuestions(
        env,
        teacher.uid,
        params.get("summary") === "1",
        params.get("saved"),
        params.get("page") === "1" ? request : undefined,
      );
    }
    if (
      request.method === "POST" &&
      new URL(request.url).searchParams.has("prepareSearch")
    )
      return prepareSearch(request, env, teacher.uid);
    if (
      request.method === "POST" &&
      new URL(request.url).searchParams.has("prepareIndex")
    )
      return prepareQuestionIndex(request, env, teacher.uid);
    if (request.method === "POST")
      return createQuestion(request, env, teacher.uid);
    if (request.method === "PUT")
      return createQuestion(request, env, teacher.uid);
    if (request.method === "DELETE")
      return deleteQuestion(request, env, teacher.uid);
  }

  if (pathname === "/api/teacher/tests") {
    const teacher = await getUser(request, env, "teacher");
    if (!teacher) {
      return Response.json({ error: "Ruxsat yo'q" }, { status: 401 });
    }
    if (request.method === "GET")
      return listTests(env, teacher.uid, searchParams);
    if (request.method === "POST") return createTest(request, env, teacher.uid);
  }

  if (
    pathname === "/api/teacher/schedule-history" &&
    request.method === "GET"
  ) {
    const teacher = await getUser(request, env, "teacher");
    if (!teacher)
      return Response.json({ error: "Ruxsat yo‘q" }, { status: 401 });
    return scheduleHistory(request, env, teacher.uid);
  }

  if (pathname === "/api/teacher/test") {
    const teacher = await getUser(request, env, "teacher");
    if (!teacher) {
      return Response.json({ error: "Ruxsat yo'q" }, { status: 401 });
    }
    if (request.method === "PATCH")
      return controlTest(request, env, teacher.uid);
    if (request.method === "PUT") return createTest(request, env, teacher.uid);
    return handleTest(request, env, teacher.uid);
  }

  if (
    pathname === "/api/student/tests" &&
    (request.method === "GET" ||
      (request.method === "POST" && searchParams.get("confirmRelease") === "1"))
  ) {
    const student = await getUser(request, env, "student");
    if (!student) {
      return Response.json({ error: "Ruxsat yo'q" }, { status: 401 });
    }
    return listStudentTests(
      env,
      student.uid,
      request.method === "POST",
      searchParams.get("dashboard") === "1"
        ? { knownMemberships: request.headers.get("X-Test-Memberships") }
        : undefined,
    );
  }

  if (pathname === "/api/student/result-view" && request.method === "POST") {
    const student = await getUser(request, env, "student");
    if (!student)
      return Response.json({ error: "Ruxsat yo‘q" }, { status: 401 });
    return recordResultView(request, env, student.uid);
  }

  if (pathname === "/api/student/attempt") {
    const student = await getUser(request, env, "student");
    if (!student) {
      return Response.json({ error: "Ruxsat yo'q" }, { status: 401 });
    }
    env = { ...env, attemptSession: student.attemptSession };
    if (request.method === "POST")
      return startAttempt(request, env, student.uid);
    if (request.method === "PUT") return saveAnswer(request, env, student.uid);
    if (request.method === "PATCH")
      return finishAttempt(request, env, student.uid);
  }

  if (
    (request.method === "GET" ||
      (request.method === "POST" &&
        searchParams.get("confirmRelease") === "1")) &&
    (pathname === "/api/teacher/history" || pathname === "/api/student/history")
  ) {
    const role = pathname === "/api/teacher/history" ? "teacher" : "student";
    const user = await getUser(request, env, role);
    if (!user) return Response.json({ error: "Ruxsat yo'q" }, { status: 401 });
    return attemptHistory(request, env, role, user.uid);
  }

  if (pathname === "/api/teacher/analysis" && request.method === "POST") {
    const teacher = await getUser(request, env, "teacher");
    if (!teacher)
      return Response.json({ error: "Ruxsat yo‘q" }, { status: 401 });
    return openAnalysis(request, env, teacher.uid);
  }

  if (pathname === "/api/student/analysis" && request.method === "GET") {
    const student = await getUser(request, env, "student");
    if (!student)
      return Response.json({ error: "Ruxsat yo‘q" }, { status: 401 });
    return studentAnalysis(request, env, student.uid);
  }

  if (
    pathname === "/api/teacher/permission-history" &&
    request.method === "GET"
  ) {
    const teacher = await getUser(request, env, "teacher");
    if (!teacher)
      return Response.json({ error: "Ruxsat yo'q" }, { status: 401 });
    return permissionHistory(request, env, teacher.uid);
  }

  if (pathname === "/api/teacher/results") {
    const teacher = await getUser(request, env, "teacher");
    if (!teacher) {
      return Response.json({ error: "Ruxsat yo'q" }, { status: 401 });
    }
    if (request.method === "GET" || request.method === "POST") {
      return handleResults(request, env, teacher.uid);
    }
  }

  if (pathname === "/api/student/leave" && request.method === "POST") {
    const student = await getUser(request, env, "student");
    if (!student) {
      return Response.json({ error: "Ruxsat yo'q" }, { status: 401 });
    }
    return recordLeave(
      request,
      { ...env, attemptSession: student.attemptSession },
      student.uid,
    );
  }

  if (
    pathname === "/api/teacher/group" &&
    (request.method === "PATCH" || request.method === "DELETE")
  ) {
    const teacher = await getUser(request, env, "teacher");
    if (!teacher) {
      return Response.json({ error: "Ruxsat yo'q" }, { status: 401 });
    }
    if (request.method === "DELETE")
      return deleteGroup(request, env, teacher.uid);
    return updateGroup(request, env, teacher.uid);
  }

  if (pathname === "/api/admin/users") {
    const admin = await getAdmin(request, env);
    if (!admin) {
      return Response.json({ error: "Ruxsat yo'q" }, { status: 401 });
    }
    return handleUsers(request, env, admin.uid, admin.attemptSession.time);
  }

  if (pathname === "/api/teacher/key") {
    const teacher = await getUser(request, env, "teacher");
    if (!teacher) {
      return Response.json({ error: "Ruxsat yo'q" }, { status: 401 });
    }
    if (request.method === "GET" || request.method === "POST") {
      return handleKey(request, env, teacher.uid);
    }
  }

  if (pathname === "/api/teacher/time" && request.method === "POST") {
    const teacher = await getUser(request, env, "teacher");
    if (!teacher) {
      return Response.json({ error: "Ruxsat yo'q" }, { status: 401 });
    }
    return addTime(request, env, teacher.uid);
  }

  if (pathname === "/api/teacher/answers" && request.method === "GET") {
    const teacher = await getUser(request, env, "teacher");
    if (!teacher) {
      return Response.json({ error: "Ruxsat yo'q" }, { status: 401 });
    }
    return studentAnswers(request, env, teacher.uid);
  }

  return Response.json({ error: "Topilmadi" }, { status: 404 });
}

export default {
  async scheduled(
    controller: { cron: string; scheduledTime: number },
    env: Env & ServiceEnv,
  ) {
    const jobs = await Promise.allSettled([
      runGrading(env, controller.scheduledTime),
      resumeRegrading(env),
    ]);
    for (const job of jobs) if (job.status === "rejected") throw job.reason;
  },
  async fetch(
    request: Request,
    env: Env & ServiceEnv & Limits,
  ): Promise<Response> {
    try {
      return await route(request, { ...env, tokenScope: {} });
    } catch (error) {
      if (error instanceof SessionRejected)
        return Response.json(
          {
            error:
              error.reason === "blocked"
                ? "Akkaunt bloklangan."
                : "Tizimga qayta kiring.",
          },
          {
            status: 401,
            headers: {
              "X-Session-State": error.reason,
              "Cache-Control": "no-store",
            },
          },
        );
      if (error instanceof AuthUnavailable)
        return Response.json(
          { error: "Kirishni tekshirib bo‘lmadi. Qayta urinib ko‘ring." },
          { status: 503 },
        );
      console.error(error);
      return Response.json(
        { error: "Serverda xatolik yuz berdi, qayta urinib ko'ring" },
        { status: 500 },
      );
    }
  },
};
