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
