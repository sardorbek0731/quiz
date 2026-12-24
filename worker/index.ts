import { getAdmin, type Env } from "./auth";
import { getAccessToken, type ServiceEnv } from "./google";
import { createTeacher } from "./users";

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

    if (pathname === "/api/admin/teachers" && request.method === "POST") {
      if (!(await getAdmin(request, env))) {
        return Response.json({ error: "Ruxsat yo'q" }, { status: 401 });
      }
      return createTeacher(request, env);
    }

    return Response.json({ error: "Topilmadi" }, { status: 404 });
  },
};
