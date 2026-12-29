import { expect, test } from "bun:test";
import { applicationRuntime } from "@chalmers-choir/runtime";
import { addressOf } from "@csk-ops/shared/targets";
import { createDiagnostics, readDiagnosticsClients } from "./diagnostics";

const staging = applicationRuntime("csk-ops", {
  NODE_ENV: "production",
  ENVIRONMENT: "staging",
  APP_VERSION: "fixture",
  APP_ORIGIN: "https://staging-ops.chalmerssangkor.se",
});
const settings = {
  development: { clientId: "dev-id", clientSecret: "dev-secret" },
  staging: { clientId: "staging-id", clientSecret: "staging-secret" },
};
test("diagnostics credentials are explicitly per environment, never local or production from staging Ops", () => {
  expect(readDiagnosticsClients(staging, undefined)).toEqual({});
  expect(readDiagnosticsClients(staging, JSON.stringify(settings))).toEqual(settings);
  for (const raw of [
    "not JSON",
    "[]",
    "null",
    '{"preview":{"clientId":"x","clientSecret":"secret"}}',
    '{"staging":{"clientId":"x"}}',
    JSON.stringify({ ...settings, production: { clientId: "prod-a", clientSecret: "prod-secret" } }),
    JSON.stringify({ ...settings, staging: settings.development }),
    JSON.stringify({ ...settings, staging: { clientId: "other", clientSecret: settings.development.clientSecret } }),
  ])
    expect(() => readDiagnosticsClients(staging, raw)).toThrow("DIAGNOSTICS_CLIENTS");
  const local = applicationRuntime("csk-ops", { NODE_ENV: "development" }, { localOrigin: "http://127.0.0.1:5176" });
  expect(() => readDiagnosticsClients(local, JSON.stringify(settings))).toThrow("DIAGNOSTICS_CLIENTS");
  const prod = applicationRuntime("csk-ops", {
    NODE_ENV: "production",
    ENVIRONMENT: "production",
    APP_VERSION: "fixture",
    APP_ORIGIN: "https://ops.chalmerssangkor.se",
  });
  expect(
    readDiagnosticsClients(prod, JSON.stringify({ production: { clientId: "prod-id", clientSecret: "prod-secret" } })),
  ).toHaveProperty("production");
});

const checkedAt = "2026-12-29T06:00:00.000Z";
const runtime = { appId: "klokkylen", environment: "staging", version: "1.0.0" } as const;
const counts = {
  cutoffMs: 123,
  liveCount: 4,
  nonLiveCount: 3,
  awaitingEligibilityCount: 1,
  eligibleCount: 2,
  retryDeferredCount: 1,
};
const partial = {
  inventoryComplete: false,
  totalCount: null,
  totalBytes: null,
  observedCount: 2,
  observedBytes: 10,
  observedLiveCount: 1,
  observedLiveBytes: 7,
  observedNonLiveCount: 0,
  observedNonLiveBytes: 0,
  observedUnmatchedCount: 1,
  observedUnmatchedBytes: 3,
  observedUnmanagedCount: 0,
  observedUnmanagedBytes: 0,
};
test("fixed scoped targets, one token per environment, coalesced reads, explicit inventory and stale/partial evidence", async () => {
  let now = Date.parse(checkedAt),
    fail = false,
    wrongEnvironment = false,
    malformed = false;
  const calls: string[] = [];
  const tokens: string[] = [];
  const issuer = addressOf("csk-hub", "staging") + "/api/auth";
  const resource = addressOf("klokkylen", "staging");
  const read = createDiagnostics(
    settings,
    async (url, init) => {
      expect(init.redirect).toBe("error");
      calls.push(url);
      if (url === issuer + "/.well-known/openid-configuration")
        return Response.json({ issuer, token_endpoint: issuer + "/token" });
      if (url === issuer + "/token") {
        tokens.push(url);
        const form = new URLSearchParams(String(init.body));
        expect(form.get("resource")).toBe(resource);
        expect(form.get("scope")).toBe("api:klokkylen.diagnostics.read");
        expect(
          atob(new Headers(init.headers).get("authorization")!.slice(6)).split(":").map(decodeURIComponent),
        ).toEqual(["staging-id", "staging-secret"]);
        return Response.json({ access_token: "fixture-token", token_type: "Bearer", expires_in: 300 });
      }
      expect(new Headers(init.headers).get("authorization")).toBe("Bearer fixture-token");
      expect(init.method).toBe("GET");
      expect(url.startsWith(resource + "/api/ops/")).toBe(true);
      if (fail) return new Response("secret upstream error", { status: 503 });
      const bound = { ...runtime, environment: wrongEnvironment ? "production" : "staging" };
      if (url.endsWith("/feature-health"))
        return Response.json({
          runtime: bound,
          checks: [{ feature: "database", state: "ok", checkedAt, durationMs: 5, private: "secret" }],
        });
      if (url.endsWith("/diagnostics"))
        return Response.json({
          runtime: bound,
          diagnostics: [
            {
              id: "storage",
              environments: ["staging"],
              effect: "read",
              parameters: [],
              label: "private",
              description: "private",
            },
            { id: "storage-inventory", environments: ["staging"], effect: "read", parameters: [] },
          ],
        });
      if (url.endsWith("/storage-inventory"))
        return Response.json({ runtime: bound, result: { state: "partial", checkedAt, values: partial } });
      if (url.endsWith("/storage"))
        return Response.json({
          runtime: bound,
          result: {
            state: "ok",
            checkedAt,
            values: { ...counts, liveCount: malformed ? -1 : 4, secretKey: "private" },
          },
        });
      throw Error("Unexpected request");
    },
    () => now,
  );
  expect(await read("production", "storage")).toEqual({ state: "unconfigured" });
  expect(calls).toEqual([]);
  const [a, b] = await Promise.all([read("staging", "feature-health"), read("staging", "feature-health")]);
  expect(a).toEqual(b);
  expect(a).toEqual({
    state: "fresh",
    fetchedAt: checkedAt,
    value: { runtime, checks: [{ feature: "database", state: "ok", checkedAt, durationMs: 5 }] },
  });
  expect((await read("staging", "catalog")).state).toBe("fresh");
  const storage = await read("staging", "storage");
  expect(storage).toEqual({
    state: "fresh",
    fetchedAt: checkedAt,
    value: { runtime, result: { state: "ok", checkedAt, values: counts } },
  });
  expect(tokens).toHaveLength(1);
  expect(calls.filter((c) => c.endsWith("/feature-health"))).toHaveLength(1);
  expect(calls.some((c) => c.endsWith("/storage-inventory"))).toBe(false);
  now += 31_000;
  await read("staging", "feature-health");
  expect((await read("staging", "storage")).state).toBe("fresh");
  expect(calls.some((c) => c.endsWith("/storage-inventory"))).toBe(false);
  const [inventory, again] = await Promise.all([
    read("staging", "storage-inventory"),
    read("staging", "storage-inventory"),
  ]);
  expect(inventory).toEqual(again);
  expect(inventory).toMatchObject({ state: "fresh", value: { result: { state: "partial", values: partial } } });
  expect(calls.filter((c) => c.endsWith("/storage-inventory"))).toHaveLength(1);
  fail = true;
  now += 31_000;
  expect(await read("staging", "storage")).toMatchObject({ state: "stale", value: { result: { values: counts } } });
  expect(JSON.stringify(await read("staging", "storage"))).not.toContain("secret upstream error");
  fail = false;
  wrongEnvironment = true;
  now += 31_000;
  expect((await read("staging", "feature-health")).state).toBe("stale");
  wrongEnvironment = false;
  malformed = true;
  now += 31_000;
  expect((await read("staging", "storage")).state).toBe("stale");
});
test("no last answer means unavailable, and redirects or foreign discovery fail closed", async () => {
  const issuer = addressOf("csk-hub", "development") + "/api/auth";
  const calls: string[] = [];
  const read = createDiagnostics(settings, async (url, init) => {
    expect(init.redirect).toBe("error");
    calls.push(url);
    if (url === issuer + "/.well-known/openid-configuration")
      return Response.json({ issuer, token_endpoint: "https://evil.example/token" });
    throw Error("No further requests allowed");
  });
  expect(await read("development", "feature-health")).toEqual({ state: "unavailable" });
  expect(calls).toEqual([issuer + "/.well-known/openid-configuration"]);
});
