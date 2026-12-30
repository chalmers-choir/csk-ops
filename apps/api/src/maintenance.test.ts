import { expect, test } from "bun:test";
import { createAuthCookies } from "@chalmers-choir/auth";
import type { MaintenanceCommand, MaintenanceIntent } from "@csk-ops/shared/maintenance";
import { createApp } from "./app";
import { createAccess } from "./auth/access";
import { createGitHub, operatorSessionLifetimeMs } from "./auth/github";
import type { Hub } from "./auth/hub";
import { createMaintenance } from "./maintenance";
import { sampleOverview } from "./sample";
import type { MaintenanceGateway } from "./sources/maintenance";

const origin = "https://ops.test";
const version = "1.2.3";
const command = (): MaintenanceCommand => ({
  id: "storage-cleanup",
  group: "Storage",
  label: "Clean up managed files",
  effect: "write",
  change: "Delete eligible managed files only.",
  destructive: true,
  environments: ["staging", "development"],
  parameters: [],
  metricKeys: ["deleted", "failed"],
});
const otherCommand: MaintenanceCommand = {
  id: "count-records",
  group: "Database",
  label: "Count records",
  effect: "read",
  destructive: false,
  environments: ["staging"],
  parameters: [],
  metricKeys: ["count"],
};
const selection = { app: "klokkylen", environment: "staging", expectedVersion: version, commandId: "storage-cleanup" };
const cookieFrom = (response: Response) =>
  response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";")[0]!)
    .filter((cookie) => !cookie.endsWith("="))
    .join("; ");

function fixture() {
  let now = Date.now();
  let githubId = 1234;
  let membership = "active";
  let servingVersion = version;
  let descriptor = command();
  let timeout = false;
  const calls: string[] = [];
  const writes: unknown[] = [];
  const invalidated: string[] = [];
  const gateway: MaintenanceGateway = {
    readCatalog: async (app, environment) => {
      calls.push(`catalog:${app}/${environment}`);
      return {
        state: "available",
        catalog: {
          runtime: { appId: app, environment, version: servingVersion },
          commands: [descriptor, otherCommand],
        },
      };
    },
    execute: async (target, requestId, actorId) => {
      writes.push({ target, requestId, actorId });
      if (timeout) throw Error("transport timeout");
      const values: Record<string, number> =
        target.command.id === otherCommand.id ? { count: 4 } : { deleted: 1, failed: 0 };
      return {
        state: "reported",
        report: {
          runtime: { appId: target.app, environment: target.environment, version: target.expectedVersion },
          commandId: target.command.id,
          requestId,
          outcome: "succeeded",
          startedAt: new Date(now).toISOString(),
          reportedAt: new Date(now).toISOString(),
          values,
        },
      };
    },
  };
  const maintenance = createMaintenance("staging", gateway, {
    now: () => now,
    health: async () => ({ ok: true, version: servingVersion }),
    invalidateDiagnostics: (app, environment) => invalidated.push(app + "/" + environment),
  });
  const github = createGitHub(
    { origin: new URL(origin), clientId: "ops", clientSecret: "test-secret" },
    (async (input) => {
      const url = new URL(input instanceof Request ? input.url : input);
      calls.push(url.pathname);
      if (url.pathname === "/login/oauth/access_token")
        return Response.json({ access_token: "opaque-token", token_type: "bearer" });
      if (url.pathname === "/user") return Response.json({ id: githubId, login: "operator" });
      if (url.pathname === "/orgs/chalmers-choir/teams/webmasters-active/memberships/operator")
        return membership === "missing" ? new Response(null, { status: 404 }) : Response.json({ state: membership });
      throw Error("Unexpected authorization request");
    }) as typeof fetch,
    () => now,
  );
  const hub: Hub = {
    issuer: "https://hub.test",
    begin: async () => ({
      url: "https://hub.test/auth",
      transaction: { verifier: "v".repeat(43), state: "s".repeat(43), nonce: "n".repeat(43), startedAt: now },
    }),
    finish: async () => ({
      id: "user-1",
      name: "Hub admin",
      identity: { issuer: "https://hub.test", subject: "user-1" },
      allowed: true,
    }),
  };
  const settings = { repository: "csk-ops", origin: new URL(origin), cookieSecret: "a-cookie-secret-of-32-characters" };
  const cookies = createAuthCookies(settings, () => now);
  const access = createAccess({
    cookies,
    hub,
    operator: {
      github,
      cookies: createAuthCookies({ ...settings, sessionLifetimeMs: operatorSessionLifetimeMs }, () => now),
    },
    maintenance,
    now: () => now,
  });
  const app = createApp({
    runtime: { version: "test", environment: "staging" },
    origin,
    access,
    maintenance,
    readOverview: async () => sampleOverview(),
  });
  const request = (path: string, cookie = "", init: RequestInit = {}) =>
    app.request(origin + path, { ...init, headers: { cookie, ...(init.headers as Record<string, string>) } });
  const post = (path: string, cookie: string, body: unknown, from = origin) =>
    request(path, cookie, {
      method: "POST",
      headers: { origin: from, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  async function begin(path: string, cookie = "") {
    const start = await request(path, cookie);
    const url = new URL(start.headers.get("location")!);
    expect(url.origin).toBe("https://github.com");
    return { state: url.searchParams.get("state")!, cookie: [cookie, cookieFrom(start)].filter(Boolean).join("; ") };
  }
  const callback = (login: { state: string; cookie: string }) =>
    request(`/api/auth/github/callback?code=code&state=${login.state}`, login.cookie);
  const signIn = async () => cookieFrom(await callback(await begin("/api/auth/github/sign-in")));
  const prepare = async (cookie: string, commandId = selection.commandId) => {
    const response = await post("/api/maintenance/intents", cookie, { ...selection, commandId });
    expect(response.status).toBe(200);
    return (await response.json()) as MaintenanceIntent;
  };
  const verify = async (cookie: string, id: string) =>
    callback(await begin(`/api/auth/github/maintenance?intentId=${id}`, cookie));
  const execute = (cookie: string, id: string, body: unknown = { confirm: true }, from = origin) =>
    post(`/api/maintenance/intents/${id}/execute`, cookie, body, from);
  return {
    calls,
    writes,
    invalidated,
    request,
    post,
    signIn,
    prepare,
    verify,
    execute,
    begin,
    callback,
    setMembership: (value: string) => {
      membership = value;
    },
    setGithubId: (value: number) => {
      githubId = value;
    },
    setVersion: (value: string) => {
      servingVersion = value;
    },
    changeDescriptor: () => {
      descriptor = { ...descriptor, change: "Different cleanup." };
    },
    expireIntent: () => {
      now += 5 * 60_000 + 1;
    },
    failWrite: () => {
      timeout = true;
    },
  };
}

test("catalog and preparation require a same-tier operator and cannot accept an actor or arbitrary command", async () => {
  const f = fixture();
  const catalog = "/api/maintenance/catalog/klokkylen/staging";
  expect((await f.request(catalog)).status).toBe(401);
  const hubStart = await f.request("/api/auth/sign-in");
  const viewer = cookieFrom(
    await f.request(`/api/auth/callback?code=code&state=${"s".repeat(43)}`, cookieFrom(hubStart)),
  );
  expect((await f.request(catalog, viewer)).status).toBe(403);
  expect((await f.post("/api/maintenance/intents", viewer, selection)).status).toBe(403);
  const operator = await f.signIn();
  expect((await f.request(catalog, operator)).status).toBe(200);
  expect((await f.request("/api/maintenance/catalog/klokkylen/production", operator)).status).toBe(403);
  expect((await f.post("/api/maintenance/intents", operator, { ...selection, environment: "production" })).status).toBe(
    403,
  );
  expect((await f.post("/api/maintenance/intents", operator, { ...selection, actorId: "github:999" })).status).toBe(
    400,
  );
  expect((await f.post("/api/maintenance/intents", operator, { ...selection, commandId: "reset-db" })).status).toBe(
    409,
  );
  expect((await f.post("/api/maintenance/intents", operator, { ...selection, commandId: "../other" })).status).toBe(
    400,
  );
  expect((await f.post("/api/maintenance/intents", operator, selection, "https://foreign.test")).status).toBe(403);
  expect(f.calls.some((call) => call.includes("catalog:klokkylen/production"))).toBe(false);
  expect(f.writes).toEqual([]);
});

test("fresh same-actor team check never dispatches, explicit confirmation is single use and binds the actor", async () => {
  const f = fixture();
  const operator = await f.signIn();
  const intent = await f.prepare(operator);
  expect(intent.state).toBe("needs-authorization");
  expect((await f.execute(operator, intent.id)).status).toBe(409);
  const authorization = await f.verify(operator, intent.id);
  expect(authorization.headers.get("location")).toBe("/maintenance#" + intent.id);
  expect(authorization.headers.getSetCookie().join()).not.toContain("session=");
  expect(f.calls.filter((path) => path.includes("/memberships/"))).toHaveLength(2);
  expect(f.writes).toHaveLength(0);
  expect((await f.execute(operator, intent.id, { confirm: false })).status).toBe(400);
  expect((await f.execute(operator, intent.id, { confirm: true }, "https://evil.test")).status).toBe(403);
  f.setGithubId(9999);
  const other = await f.signIn();
  expect((await f.request(`/api/maintenance/intents/${intent.id}`, other)).status).toBe(404);
  expect((await f.execute(other, intent.id)).status).toBe(409);
  const results = await Promise.all([f.execute(operator, intent.id), f.execute(operator, intent.id)]);
  expect(results.map((response) => response.status).sort()).toEqual([200, 409]);
  expect(f.invalidated).toEqual(["klokkylen/staging"]);
  const answer = await results.find((response) => response.ok)!.json();
  expect(answer).toMatchObject({ state: "reported", report: { requestId: intent.id, outcome: "succeeded" } });
  expect(f.writes).toEqual([
    {
      target: expect.objectContaining({ app: "klokkylen", environment: "staging", expectedVersion: version }),
      requestId: intent.id,
      actorId: "github:1234",
    },
  ]);
});

test("team revocation and account switching fail the step-up without ever executing", async () => {
  for (const problem of ["membership", "actor"] as const) {
    const f = fixture();
    const cookie = await f.signIn();
    const intent = await f.prepare(cookie);
    if (problem === "membership") f.setMembership("missing");
    else f.setGithubId(9999);
    const verification = await f.verify(cookie, intent.id);
    expect(verification.headers.get("location")).toBe("/maintenance#authorization-failed");
    expect((await f.execute(cookie, intent.id)).status).toBe(409);
    expect(f.writes).toEqual([]);
    expect(f.invalidated).toEqual([]);
  }
});

test("version, descriptor changes and expired or revoked intents cannot reach the write endpoint", async () => {
  for (const problem of ["version", "descriptor", "expiration", "signout"] as const) {
    const f = fixture();
    const cookie = await f.signIn();
    const intent = await f.prepare(cookie);
    await f.verify(cookie, intent.id);
    if (problem === "version") f.setVersion("2.0.0");
    if (problem === "descriptor") f.changeDescriptor();
    if (problem === "expiration") f.expireIntent();
    if (problem === "signout") await f.post("/api/auth/sign-out", cookie, {});
    const response = await f.execute(cookie, intent.id);
    if (problem === "expiration" || problem === "signout") expect(response.status).toBe(409);
    else expect(await response.json()).toMatchObject({ state: "not-sent", reason: "target-changed" });
    expect(f.writes).toEqual([]);
    expect(f.invalidated).toEqual([]);
  }
});

test("a lost write response is unknown, intent stays consumed and no retry is dispatched", async () => {
  const f = fixture();
  const cookie = await f.signIn();
  const intent = await f.prepare(cookie);
  await f.verify(cookie, intent.id);
  f.failWrite();
  expect(await (await f.execute(cookie, intent.id)).json()).toEqual({ state: "unknown", requestId: intent.id });
  expect((await f.execute(cookie, intent.id)).status).toBe(409);
  expect(f.writes).toHaveLength(1);
  expect(f.invalidated).toEqual(["klokkylen/staging"]);
});

test("a second app-published parameterless command is discovered and bound without an Ops allowlist", async () => {
  const f = fixture();
  const operator = await f.signIn();
  const intent = await f.prepare(operator, otherCommand.id);
  expect(intent.command).toEqual(otherCommand);
  expect((await f.execute(operator, intent.id)).status).toBe(409);
  expect((await f.verify(operator, intent.id)).headers.get("location")).toBe("/maintenance#" + intent.id);
  expect(f.writes).toHaveLength(0);
  const result = await f.execute(operator, intent.id);
  expect(result.status).toBe(200);
  expect(await result.json()).toMatchObject({
    state: "reported",
    report: { commandId: otherCommand.id, values: { count: 4 } },
  });
  expect(f.writes).toMatchObject([{ target: { command: otherCommand }, actorId: "github:1234" }]);
  expect(f.invalidated).toEqual([]);
  expect((await f.execute(operator, intent.id)).status).toBe(409);
});
