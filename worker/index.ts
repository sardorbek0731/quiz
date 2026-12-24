export default {
  async fetch(request: Request): Promise<Response> {
    const { pathname } = new URL(request.url);

    if (pathname === "/api/health") {
      return Response.json({ ok: true });
    }

    return Response.json({ error: "Topilmadi" }, { status: 404 });
  },
};
