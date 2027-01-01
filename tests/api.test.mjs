import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const shared = new URL("../src/shared/", import.meta.url);
registerHooks({
  resolve(id, ctx, next) {
    if (ctx.parentURL?.startsWith(shared.href) && id === "./firebase")
      return {
        url: "data:text/javascript,export const auth = {currentUser:null}",
        shortCircuit: true,
      };
    return next(id, ctx);
  },
});

for (const failure of ["read", "write", "during"])
  test(
    "the API keeps one device when browser storage fails: " + failure,
    async (t) => {
      const { api } = await import("../src/shared/api.ts?" + failure);
      const ids = [];
      t.mock.method(globalThis, "fetch", async (_, init) => {
        ids.push(init.headers.get("X-Device"));
        return Response.json({});
      });
      const initial = failure === "during" ? crypto.randomUUID() : null;
      const previous = Object.getOwnPropertyDescriptor(
        globalThis,
        "localStorage",
      );
      Object.defineProperty(globalThis, "localStorage", {
        configurable: true,
        value: {
          getItem() {
            if (failure === "read" || ids.length) throw new Error("blocked");
            return initial;
          },
          setItem() {
            throw new Error("full");
          },
        },
      });
      t.after(() => {
        if (previous)
          Object.defineProperty(globalThis, "localStorage", previous);
        else delete globalThis.localStorage;
      });
      await api("/api/student/tests");
      await api("/api/student/attempt", { method: "PUT" });
      assert.ok(ids[0]);
      assert.equal(ids[1], ids[0]);
      if (initial) assert.equal(ids[0], initial);
    },
  );

test("only the current session handles a confirmed denial and mutations are never replayed", async (t) => {
  const { api, onSessionRejected } = await import(
    "../src/shared/api.ts?session"
  );
  const { auth } = await import(
    "data:text/javascript,export const auth = {currentUser:null}"
  );
  let token = "old";
  auth.currentUser = { getIdToken: async () => token };
  const events = [];
  const off = onSessionRejected((reason) => events.push(reason));
  t.after(() => {
    off();
    auth.currentUser = null;
  });
  let reason;
  let renew = false;
  const send = t.mock.method(globalThis, "fetch", async () => {
    if (renew) token = "new";
    return new Response(null, {
      status: 401,
      headers: reason ? { "X-Session-State": reason } : {},
    });
  });
  const put = () => api("/api/student/attempt", { method: "PUT" });
  await put();
  assert.deepEqual(events, []);
  reason = "expired";
  renew = true;
  await assert.rejects(put());
  assert.deepEqual(events, []);
  renew = false;
  await put();
  assert.deepEqual(events, ["expired"]);
  assert.equal(send.mock.callCount(), 3);
});
