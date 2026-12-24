import { getAdmin, type Env } from "./auth";

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(request.url);

    if (pathname === "/api/health") {
      return Response.json({ ok: true });
    }

    if (pathname === "/api/admin/me") {
      const admin = await getAdmin(request, env);
      if (!admin) {
        return Response.json({ error: "Ruxsat yo'q" }, { status: 401 });
      }
      return Response.json(admin);
    }

    return Response.json({ error: "Topilmadi" }, { status: 404 });
  },
};
