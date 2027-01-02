import test from "node:test";
import assert from "node:assert/strict";
import { getAccessToken } from "../worker/google.ts";

// Exercise the real token client without using a service account or a network.
const pair = await crypto.subtle.generateKey(
  {
    name: "RSASSA-PKCS1-v1_5",
    modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]),
    hash: "SHA-256",
  },
  true,
  ["sign", "verify"],
);
const encoded = Buffer.from(
  await crypto.subtle.exportKey("pkcs8", pair.privateKey),
).toString("base64");
const account = (name) => ({
  tokenScope: {},
  FIREBASE_CLIENT_EMAIL: name + "@example.invalid",
  FIREBASE_PRIVATE_KEY:
    "-----BEGIN PRIVATE KEY-----\\n" + encoded + "\\n-----END PRIVATE KEY-----",
});
const token = (value, seconds = 3600) =>
  Response.json({ access_token: value, expires_in: seconds });

test("an incomplete service response cannot poison subsequent requests", async (t) => {
  const env = account("first");
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () =>
    ++calls === 1 ? Response.json({}) : token("ready"),
  );
  await assert.rejects(getAccessToken(env));
  assert.equal(await getAccessToken(env), "ready");
  assert.equal(calls, 2);
});

test("concurrent calls share one refresh, respect short lifetimes and keep service identities separate", async (t) => {
  const env = account("second");
  let calls = 0,
    now = 1_900_000_000_000;
  t.mock.method(Date, "now", () => now);
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(url, "https://oauth2.googleapis.com/token");
    const parts = init.body.get("assertion").split(".");
    assert.equal(
      await crypto.subtle.verify(
        "RSASSA-PKCS1-v1_5",
        pair.publicKey,
        Buffer.from(parts[2], "base64url"),
        new TextEncoder().encode(parts.slice(0, 2).join(".")),
      ),
      true,
    );
    return token(String(++calls), 120);
  });
  const batch = () =>
    Promise.all(Array.from({ length: 10 }, () => getAccessToken({ ...env })));
  assert.deepEqual(await batch(), Array(10).fill("1"));
  assert.equal(await getAccessToken(env), "1");
  now += 120000;
  assert.deepEqual(await batch(), Array(10).fill("2"));
  assert.equal(await getAccessToken(account("third")), "3");
  assert.equal(calls, 3);
});

test("a response without a lifetime is never reused by a later request", async (t) => {
  const env = account("short");
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ access_token: String(++calls) }),
  );
  assert.equal(await getAccessToken(env), "1");
  assert.equal(await getAccessToken(account("short")), "2");
});

test("a failed shared refresh releases the next call", async (t) => {
  const env = account("fourth");
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () =>
    ++calls === 1 ? new Response(null, { status: 503 }) : token("next"),
  );
  const attempts = await Promise.allSettled([
    getAccessToken(env),
    getAccessToken(env),
  ]);
  assert.deepEqual(
    attempts.map((a) => a.status),
    ["rejected", "rejected"],
  );
  assert.equal(await getAccessToken(env), "next");
  assert.equal(calls, 2);
});
