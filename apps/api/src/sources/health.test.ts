import { expect, test } from "bun:test";
import { readHealth } from "./health";

test("public health uses the canonical public address and no redirect", async () => {
  const health = await readHealth("chalmers-sangkor", "production", async (url, init) => {
    expect(url).toBe("https://chalmerssangkor.se/api/health/");
    expect(init.redirect).toBe("manual");
    return Response.json({ status: "ok", version: "0.7.1", environment: "production" });
  });
  expect(health).toEqual({ ok: true, version: "0.7.1" });
  for (const response of [
    new Response("<html>WordPress</html>", { status: 200 }),
    Response.json({ status: "ok", version: "0.7.1", environment: "staging" }),
    Response.json({ status: "ok", version: "0.7.1", environment: "production", appId: "klokkylen" }),
  ]) {
    expect(await readHealth("chalmers-sangkor", "production", async () => response)).toMatchObject({
      ok: false,
      reason: "invalid_response",
    });
  }
  expect(
    await readHealth("chalmers-sangkor", "production", async () => new Response("", { status: 404 })),
  ).toMatchObject({ ok: false, reason: "http", status: 404 });
});

test("public health reports DNS, TLS and timeout failures without exposing error bodies", async () => {
  for (const [code, reason] of [
    ["DNS_ENOTFOUND", "dns"],
    ["CERT_HAS_EXPIRED", "tls"],
  ] as const) {
    let attempts = 0;
    const result = await readHealth("klokkylen", "staging", async () => {
      attempts++;
      throw Object.assign(new Error("must not expose private error text"), { code });
    });
    expect(result).toEqual({ ok: false, reason });
    expect(attempts).toBe(2);
  }
  expect(
    await readHealth("klokkylen", "staging", async () => {
      throw new DOMException("timeout", "TimeoutError");
    }),
  ).toEqual({ ok: false, reason: "timeout" });
});
