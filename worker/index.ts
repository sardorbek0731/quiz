import { getAdmin, type Env } from "./auth";
import { getAccessToken, type ServiceEnv } from "./google";
import { createTeacher, listTeachers } from "./users";

export default {
  async fetch(request: Request, env: Env & ServiceEnv): Promise<Response> {
    const { pathname } = new URL(request.url);

    if (pathname === "/api/health") {
      return Response.json({ ok: true });
    }

    if (pathname === "/api/admin/me") {
      const admin = await getAdmin(request, env);
      if (!admin) {
        return Response.json({ error: "Ruxsat yo'q" }, { status: 401 });
      }
      await getAccessToken(env);
      return Response.json({ ...admin, service: true });
    }

    if (pathname === "/api/admin/teachers") {
      if (!(await getAdmin(request, env))) {
        return Response.json({ error: "Ruxsat yo'q" }, { status: 401 });
      }
      if (request.method === "GET") return listTeachers(env);
      if (request.method === "POST") return createTeacher(request, env);
    }

    return Response.json({ error: "Topilmadi" }, { status: 404 });
  },
};
