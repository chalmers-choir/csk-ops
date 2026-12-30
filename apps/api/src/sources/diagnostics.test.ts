import { expect, test } from "bun:test";
import { applicationRuntime } from "@chalmers-choir/runtime";
import { addressOf, apps } from "@csk-ops/shared/targets";
import { boundedJson, createDiagnostics, readDiagnosticsClients, serviceClientFor } from "./diagnostics";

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
  expect(() => readDiagnosticsClients(prod, JSON.stringify(settings))).toThrow("DIAGNOSTICS_CLIENTS");
  expect(
    readDiagnosticsClients(prod, JSON.stringify({ production: { clientId: "prod-id", clientSecret: "prod-secret" } })),
  ).toHaveProperty("production");
});

test("cross-tier service clients bind the selected Hub and public website origin, never Ops's own tier", async () => {
  for (const [environment, issuer, resource] of [
    ["development", "https://dev-portal.chalmerssangkor.se/api/auth", "https://dev.chalmerssangkor.se"],
    ["staging", "https://staging-portal.chalmerssangkor.se/api/auth", "https://staging.chalmerssangkor.se"],
    ["production", "https://portal.chalmerssangkor.se/api/auth", "https://chalmerssangkor.se"],
  ] as const) {
    const calls: string[] = [];
    const client = serviceClientFor(
      "chalmers-sangkor",
      environment,
      { clientId: `${environment}-fixture`, clientSecret: `${environment}-secret` },
      "diagnostics.read",
      async (url, init) => {
        calls.push(url);
        expect(init.redirect).toBe("error");
        if (url === issuer + "/.well-known/openid-configuration")
          return Response.json({ issuer, token_endpoint: issuer + "/token" });
        if (url === issuer + "/token") {
          const form = new URLSearchParams(String(init.body));
          expect(form.get("resource")).toBe(resource);
          expect(form.get("scope")).toBe("api:chalmers-sangkor.diagnostics.read");
          expect(
            atob(new Headers(init.headers).get("authorization")!.slice(6)).split(":").map(decodeURIComponent),
          ).toEqual([`${environment}-fixture`, `${environment}-secret`]);
          return Response.json({ access_token: "fixture-token", token_type: "Bearer", expires_in: 300 });
        }
        expect(url).toBe(resource + "/api/ops/diagnostics/");
        expect(new Headers(init.headers).get("authorization")).toBe("Bearer fixture-token");
        return Response.json({});
      },
    );
    expect((await client.request("/api/ops/diagnostics/")).ok).toBe(true);
    expect(calls).toEqual([
      issuer + "/.well-known/openid-configuration",
      issuer + "/token",
      resource + "/api/ops/diagnostics/",
    ]);
  }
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
test("fixed scoped targets, one token per app and environment, coalesced reads, explicit inventory and stale/partial evidence", async () => {
  let now = Date.parse(checkedAt),
    fail = false,
    wrongEnvironment = false,
    malformed = false,
    featureReuseMs: unknown = 15_000,
    featureState = "ok";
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
          checks: [
            {
              feature: "database",
              state: featureState,
              checkedAt,
              durationMs: 5,
              reuseMs: featureReuseMs,
              private: "secret",
            },
          ],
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
  expect(await read("klokkylen", "production", "storage")).toEqual({ state: "unconfigured" });
  expect(calls).toEqual([]);
  const [a, b] = await Promise.all([
    read("klokkylen", "staging", "feature-health"),
    read("klokkylen", "staging", "feature-health"),
  ]);
  expect(a).toEqual(b);
  expect(a).toEqual({
    state: "fresh",
    fetchedAt: checkedAt,
    value: { runtime, checks: [{ feature: "database", state: "ok", checkedAt, durationMs: 5, reuseMs: 15_000 }] },
  });
  expect((await read("klokkylen", "staging", "catalog")).state).toBe("fresh");
  const storage = await read("klokkylen", "staging", "storage");
  expect(storage).toEqual({
    state: "fresh",
    fetchedAt: checkedAt,
    value: { runtime, result: { state: "ok", checkedAt, values: counts } },
  });
  expect(tokens).toHaveLength(1);
  expect(calls.filter((c) => c.endsWith("/feature-health"))).toHaveLength(1);
  expect(calls.some((c) => c.endsWith("/storage-inventory"))).toBe(false);
  now += 31_000;
  await read("klokkylen", "staging", "feature-health");
  expect((await read("klokkylen", "staging", "storage")).state).toBe("fresh");
  expect(calls.some((c) => c.endsWith("/storage-inventory"))).toBe(false);
  const [inventory, again] = await Promise.all([
    read("klokkylen", "staging", "storage-inventory"),
    read("klokkylen", "staging", "storage-inventory"),
  ]);
  expect(inventory).toEqual(again);
  expect(inventory).toMatchObject({ state: "fresh", value: { result: { state: "partial", values: partial } } });
  expect(calls.filter((c) => c.endsWith("/storage-inventory"))).toHaveLength(1);
  fail = true;
  now += 31_000;
  expect(await read("klokkylen", "staging", "storage")).toMatchObject({
    state: "stale",
    value: { result: { values: counts } },
  });
  expect(JSON.stringify(await read("klokkylen", "staging", "storage"))).not.toContain("secret upstream error");
  fail = false;
  wrongEnvironment = true;
  now += 31_000;
  expect((await read("klokkylen", "staging", "feature-health")).state).toBe("stale");
  wrongEnvironment = false;
  malformed = true;
  now += 31_000;
  expect((await read("klokkylen", "staging", "storage")).state).toBe("stale");
  for (const invalid of [-1, 1.5, 1_800_001, "15000", null]) {
    now += 31_000;
    featureReuseMs = invalid;
    expect((await read("klokkylen", "staging", "feature-health")).state).toBe("stale");
  }
  now += 31_000;
  featureReuseMs = undefined;
  expect(await read("klokkylen", "staging", "feature-health")).toMatchObject({
    state: "fresh",
    value: { checks: [{ feature: "database", state: "ok", checkedAt }] },
  });
  now += 31_000;
  featureState = "off";
  featureReuseMs = 1;
  expect((await read("klokkylen", "staging", "feature-health")).state).toBe("stale");
  now += 31_000;
  featureReuseMs = 0;
  expect(await read("klokkylen", "staging", "feature-health")).toMatchObject({
    state: "fresh",
    value: { checks: [{ feature: "database", state: "off", checkedAt, reuseMs: 0 }] },
  });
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
  expect(await read("klokkylen", "development", "feature-health")).toEqual({ state: "unavailable" });
  expect(calls).toEqual([issuer + "/.well-known/openid-configuration"]);
});

test("portfolio calls bind the correct audience, scope, runtime and per-target credentials; website uses canonical slash", async () => {
  const issuer = addressOf("csk-hub", "staging") + "/api/auth";
  const granted: string[] = [];
  const fetched: string[] = [];
  const read = createDiagnostics(settings, async (url, init) => {
    expect(init.redirect).toBe("error");
    if (url === issuer + "/.well-known/openid-configuration")
      return Response.json({ issuer, token_endpoint: issuer + "/token" });
    if (url === issuer + "/token") {
      const form = new URLSearchParams(String(init.body));
      const app = apps.find(({ id }) => addressOf(id, "staging") === form.get("resource"));
      if (!app) throw Error("Unexpected audience");
      expect(form.get("scope")).toBe(`api:${app.id}.diagnostics.read`);
      expect(atob(new Headers(init.headers).get("authorization")!.slice(6)).split(":").map(decodeURIComponent)).toEqual(
        ["staging-id", "staging-secret"],
      );
      granted.push(app.id);
      return Response.json({ access_token: app.id, token_type: "Bearer", expires_in: 300 });
    }
    const app = apps.find(({ id }) => addressOf(id, "staging") === new URL(url).origin);
    if (!app) throw Error("Unexpected app");
    expect(new Headers(init.headers).get("authorization")).toBe(`Bearer ${app.id}`);
    expect(new URL(url).pathname).toBe("/api/ops/feature-health" + (app.id === "chalmers-sangkor" ? "/" : ""));
    fetched.push(app.id);
    return Response.json({
      runtime: { appId: app.id === "csk-hub" ? "klokkylen" : app.id, environment: "staging", version: "1.0.0" },
      checks: [],
    });
  });
  for (const { id } of apps) {
    expect((await read(id, "staging", "feature-health")).state).toBe(id === "csk-hub" ? "unavailable" : "fresh");
  }
  expect(granted.sort()).toEqual(apps.map(({ id }) => id).sort());
  expect(fetched.sort()).toEqual(granted);
});

test("invalidating target diagnostics after a write cannot re-cache older in-flight reads", async () => {
  let observed = 0;
  let startOld!: () => void;
  let finishOld!: () => void;
  const oldStarted = new Promise<void>((resolve) => {
    startOld = resolve;
  });
  const oldPending = new Promise<void>((resolve) => {
    finishOld = resolve;
  });
  const issuer = addressOf("csk-hub", "staging") + "/api/auth";
  const resource = addressOf("klokkylen", "staging");
  const read = createDiagnostics(settings, async (url) => {
    if (url === issuer + "/.well-known/openid-configuration")
      return Response.json({ issuer, token_endpoint: issuer + "/token" });
    if (url === issuer + "/token")
      return Response.json({ access_token: "fixture-token", token_type: "Bearer", expires_in: 300 });
    expect(url).toBe(resource + "/api/ops/diagnostics/storage");
    const count = ++observed;
    if (count === 1) {
      startOld();
      await oldPending;
    }
    return Response.json({ runtime, result: { state: "ok", checkedAt, values: { ...counts, liveCount: count } } });
  });
  const before = read("klokkylen", "staging", "storage");
  await oldStarted;
  read.invalidateTarget("klokkylen", "staging");
  const after = await read("klokkylen", "staging", "storage");
  expect(after).toMatchObject({ state: "fresh", value: { result: { values: { liveCount: 2 } } } });
  finishOld();
  expect(await before).toMatchObject({ state: "fresh", value: { result: { values: { liveCount: 1 } } } });
  expect(await read("klokkylen", "staging", "storage")).toEqual(after);
  expect(observed).toBe(2);
});

test("target invalidation clears cached counts, inventory, catalog and feature observations without making requests", async () => {
  const calls: Record<string, number> = {};
  const issuer = addressOf("csk-hub", "staging") + "/api/auth";
  const resource = addressOf("klokkylen", "staging");
  const another = addressOf("utantill", "staging");
  const read = createDiagnostics(settings, async (url) => {
    if (url === issuer + "/.well-known/openid-configuration")
      return Response.json({ issuer, token_endpoint: issuer + "/token" });
    if (url === issuer + "/token")
      return Response.json({ access_token: "fixture-token", token_type: "Bearer", expires_in: 300 });
    const count = (calls[url] = (calls[url] ?? 0) + 1);
    const current = url.startsWith(another) ? { ...runtime, appId: "utantill" } : runtime;
    if (url.endsWith("/feature-health"))
      return Response.json({
        runtime: current,
        checks: [{ feature: "database", checkedAt, state: "ok", durationMs: count }],
      });
    if (url.endsWith("/storage-inventory"))
      return Response.json({
        runtime: current,
        result: { state: "partial", checkedAt, values: { ...partial, observedBytes: count } },
      });
    if (url.endsWith("/storage"))
      return Response.json({
        runtime: current,
        result: { state: "ok", checkedAt, values: { ...counts, liveCount: count } },
      });
    return Response.json({ runtime: current, diagnostics: [] });
  });
  const kinds = ["storage", "storage-inventory", "catalog", "feature-health"] as const;
  for (const kind of kinds) {
    expect((await read("klokkylen", "staging", kind)).state).toBe("fresh");
    expect((await read("utantill", "staging", kind)).state).toBe("fresh");
  }
  expect(Object.values(calls)).toEqual(Array(8).fill(1));
  read.invalidateTarget("klokkylen", "staging");
  expect(Object.values(calls)).toEqual(Array(8).fill(1));
  for (const kind of kinds) {
    expect((await read("klokkylen", "staging", kind)).state).toBe("fresh");
    expect((await read("utantill", "staging", kind)).state).toBe("fresh");
  }
  expect(
    Object.entries(calls)
      .filter(([url]) => url.startsWith(resource))
      .map(([, count]) => count),
  ).toEqual(Array(4).fill(2));
  expect(
    Object.entries(calls)
      .filter(([url]) => url.startsWith(another))
      .map(([, count]) => count),
  ).toEqual(Array(4).fill(1));
});

test("a stalled response body or cleanup does not block a diagnostic read", async () => {
  const oversized = new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(64 * 1024 + 1));
      },
      cancel() {
        return new Promise<void>(() => {});
      },
    }),
  );
  await expect(boundedJson(oversized, false, AbortSignal.timeout(20))).rejects.toThrow("Response too large");
  const stalled = new Response(
    new ReadableStream({
      pull() {
        return new Promise<void>(() => {});
      },
      cancel() {
        return new Promise<void>(() => {});
      },
    }),
  );
  await expect(boundedJson(stalled, false, AbortSignal.timeout(20))).rejects.toThrow();
});

test("an ignored request abort returns unavailable promptly, coalesces unfinished probe and recovers after it settles", async () => {
  const issuer = addressOf("csk-hub", "staging") + "/api/auth";
  const resource = addressOf("klokkylen", "staging");
  let now = Date.parse(checkedAt);
  let probes = 0;
  let aborted: AbortSignal | null | undefined;
  let release!: (response: Response) => void;
  const old = new Promise<Response>((resolve) => {
    release = resolve;
  });
  const result = () =>
    Response.json({ runtime, checks: [{ feature: "database", state: "ok", checkedAt, durationMs: probes }] });
  const read = createDiagnostics(
    settings,
    async (url, init) => {
      if (url === issuer + "/.well-known/openid-configuration")
        return Response.json({ issuer, token_endpoint: issuer + "/token" });
      if (url === issuer + "/token")
        return Response.json({ access_token: "fixture-token", token_type: "Bearer", expires_in: 300 });
      expect(url).toBe(resource + "/api/ops/feature-health");
      probes++;
      if (probes === 1) {
        aborted = init.signal;
        return old;
      }
      return result();
    },
    () => now,
    100,
  );
  expect(await read("klokkylen", "staging", "feature-health")).toEqual({ state: "unavailable" });
  expect(aborted?.aborted).toBe(true);
  now += 31_000;
  expect(await read("klokkylen", "staging", "feature-health")).toEqual({ state: "unavailable" });
  expect(probes).toBe(1);
  release(result());
  await Bun.sleep(5);
  expect(await read("klokkylen", "staging", "feature-health")).toMatchObject({
    state: "fresh",
    value: { checks: [{ durationMs: 2 }] },
  });
  expect(probes).toBe(2);
});
