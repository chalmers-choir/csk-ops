import { expect, spyOn, test } from "bun:test";
import { createHmac } from "node:crypto";
import { applicationAuth, createAuthCookies } from "@chalmers-choir/auth";
import { Hono } from "hono";
import { createApp } from "./app";
import { createAccess, type AccessEnv } from "./auth/access";
import { createGitHub, operatorSessionLifetimeMs } from "./auth/github";
import { hasAccess, type Hub, type HubUser } from "./auth/hub";
import { log } from "./log";
import { sampleOverview } from "./sample";
import type { ReadDiagnostics } from "./sources/diagnostics";
import type { FeaturePoller } from "./sources/feature-poller";

const origin = "https://ops.example.test";
const issuer = "https://hub.example.test/api/auth";
const state = "s".repeat(43);

function start(user: Partial<HubUser> = {}, now = Date.now) {
  const hub: Hub = {
    issuer,
    begin: async () => ({
      url: "https://hub.example.test/authorize",
      transaction: { verifier: "v".repeat(43), state, nonce: "n".repeat(43), startedAt: now() },
    }),
    finish: async () => ({
      id: "user-1",
      identity: { issuer, subject: "user-1" },
      name: "Test Person",
      allowed: true,
      ...user,
    }),
  };
  const cookies = createAuthCookies(
    { cookieSecret: "a-cookie-secret-of-32-characters", origin: new URL(origin), repository: "csk-ops" },
    now,
  );
  const access = createAccess({ hub, cookies, now });
  const app = createApp({
    runtime: { version: "1.0.0", environment: "staging" },
    access,
    readOverview: async () => sampleOverview(),
    origin,
  });
  return (path: string, cookie = "", init: RequestInit = {}) =>
    app.request(origin + path, { ...init, headers: { cookie, ...(init.headers as Record<string, string>) } });
}

const cookieFrom = (response: Response) =>
  response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";")[0]!)
    .filter((cookie) => !cookie.endsWith("="))
    .join("; ");

async function signIn(request: ReturnType<typeof start>) {
  const started = await request("/api/auth/sign-in");
  return request(`/api/auth/callback?code=code&state=${state}`, cookieFrom(started));
}

test("health is open and has the version", async () => {
  const response = await start()("/api/health");
  expect(await response.json()).toEqual({ status: "ok", version: "1.0.0", environment: "staging" });
  expect(response.headers.get("cache-control")).toBe("no-store");
  const policy = response.headers
    .get("content-security-policy")
    ?.split(";")
    .map((directive) => directive.trim());
  expect(policy).toContain("default-src 'self'");
  expect(policy).toContain("script-src 'self'");
});

test("everything else needs a session, also addresses that don't exist", async () => {
  const request = start();
  for (const path of ["/api/overview", "/api/session", "/api/maintenance"]) {
    expect((await request(path)).status).toBe(401);
  }
});

test("someone with access signs in", async () => {
  const request = start();
  const response = await signIn(request);
  expect(response.headers.get("location")).toBe("/");
  expect(response.headers.getSetCookie().join()).toMatch(/__Host-csk-ops_session=.*HttpOnly.*SameSite=Lax.*Secure/);
  const cookie = cookieFrom(response);
  expect(await (await request("/api/session", cookie)).json()).toEqual({ name: "Test Person", role: "viewer" });
  expect((await request("/api/overview", cookie)).status).toBe(200);
});

test("sign-in returns to the page it started from, but never to another site", async () => {
  const request = start();
  const returnedTo = async (path: string) => {
    const started = await request(`/api/auth/sign-in?returnTo=${encodeURIComponent(path)}`);
    const response = await request(`/api/auth/callback?code=code&state=${state}`, cookieFrom(started));
    return response.headers.get("location");
  };
  expect(await returnedTo("/csk-bookie#staging")).toBe("/csk-bookie#staging");
  for (const path of ["//evil.test", "https://evil.test", "/\\evil.test", "/\t/evil.test", "/unknown", "/csk-hub#x"]) {
    expect(await returnedTo(path)).toBe("/");
  }
});

test("someone without access gets no session", async () => {
  const response = await signIn(start({ allowed: false }));
  expect(response.headers.get("location")).toBe("/?sign-in=refused");
  expect(cookieFrom(response)).toBe("");
});

test("a changed cookie, and the sign-in's own cookie, are no session", async () => {
  const request = start();
  const session = cookieFrom(await signIn(request));
  const tampered = session.replace(/(session=)./, "$1x");
  expect(tampered).not.toBe(session);
  expect((await request("/api/session", tampered)).status).toBe(401);
  const other = cookieFrom(await request("/api/auth/sign-in"));
  expect((await request("/api/session", other.replace("csk-ops_login", "csk-ops_session"))).status).toBe(401);
});

test("a callback nobody started doesn't sign in", async () => {
  const response = await start()(`/api/auth/callback?code=code&state=${state}`);
  expect(response.headers.get("location")).toBe("/?sign-in=failed");
  expect(cookieFrom(response)).toBe("");
});

test("another site can't sign someone out", async () => {
  const request = start();
  const post = (from: string) =>
    request("/api/auth/sign-out", "", {
      method: "POST",
      headers: { origin: from, "content-type": "text/plain" },
    });
  expect((await post("https://evil.example.test")).status).toBe(403);
  expect((await post(origin)).status).toBe(204);
});

test("only Hub's website access lets someone in", () => {
  const claim = "https://chalmerssangkor.se/claims/website-roles";
  expect(hasAccess({ [claim]: ["admin"] })).toBe(true);
  expect(hasAccess({ [claim]: [] })).toBe(false);
  expect(hasAccess({ [claim]: "administrator" })).toBe(false);
  expect(hasAccess({ roles: ["admin"] })).toBe(false);
});

// Old cookie names and Hono signatures are not accepted after adopting shared auth.
test("legacy Hono cookies require a fresh sign-in", async () => {
  const legacyCookie = (name: string, value: unknown) => {
    const raw = Buffer.from(JSON.stringify({ cookie: name, expires: Date.now() + 60_000, value })).toString(
      "base64url",
    );
    const signature = createHmac("sha256", "a-cookie-secret-of-32-characters").update(raw).digest("base64");
    return `__Host-${name}=${encodeURIComponent(`${raw}.${signature}`)}`;
  };
  const request = start();
  const session = legacyCookie("csk-ops-session", { id: "user-1", name: "Test Person" });
  expect((await request("/api/session", session)).status).toBe(401);
  const transaction = legacyCookie("csk-ops-sign-in", {
    verifier: "verifier",
    state: "state",
    nonce: "nonce",
    returnTo: "/",
  });
  const response = await request(`/api/auth/callback?code=code&state=${state}`, transaction);
  expect(response.headers.get("location")).toBe("/?sign-in=failed");
  expect(cookieFrom(response)).toBe("");
  const fresh = cookieFrom(await signIn(request));
  expect((await request("/api/session", fresh)).status).toBe(200);
});

test("session expires after 12 hours, with no renewal on read, and logout clears the cookie", async () => {
  let time = Date.now();
  const request = start({}, () => time);
  const response = await signIn(request);
  expect(response.headers.getSetCookie().join()).toContain("Max-Age=43200");
  const cookie = cookieFrom(response);
  time += 12 * 60 * 60 * 1000 - 1;
  const last = await request("/api/session", cookie);
  expect(last.status).toBe(200);
  expect(last.headers.getSetCookie()).toEqual([]);
  time += 1;
  expect((await request("/api/session", cookie)).status).toBe(401);
  const logout = await request("/api/auth/sign-out", cookie, { method: "POST", headers: { origin } });
  expect(logout.status).toBe(204);
  expect(logout.headers.getSetCookie().join()).toContain("__Host-csk-ops_session=; Max-Age=0");
});

test("login expires after 10 minutes", async () => {
  let time = Date.now();
  const request = start({}, () => time);
  const response = await request("/api/auth/sign-in");
  expect(response.headers.getSetCookie().join()).toContain("Max-Age=600");
  time += 10 * 60 * 1000;
  const callback = await request(`/api/auth/callback?code=code&state=${state}`, cookieFrom(response));
  expect(callback.headers.get("location")).toBe("/?sign-in=failed");
  expect(cookieFrom(callback)).toBe("");
});

test("a local developer can still sign in without Hub using a host-only cookie", async () => {
  const local = "http://127.0.0.1";
  const app = createApp({
    runtime: { version: "dev", environment: "development" },
    access: createAccess({
      hub: undefined,
      cookies: applicationAuth(
        "csk-ops",
        { NODE_ENV: "development", APP_ORIGIN: local },
        { hub: "required", cookies: "required", local: { hub: "optional", ephemeralCookies: true } },
      ).cookies,
      localSignIn: true,
    }),
    readOverview: async () => sampleOverview(),
  });
  const response = await app.request(local + "/api/auth/sign-in");
  const header = response.headers.getSetCookie().join();
  expect(header).toMatch(/^csk-ops_session=/);
  expect(header).not.toContain("Secure");
  expect(header).not.toContain("Domain=");
  expect((await app.request(local + "/api/session", { headers: { cookie: cookieFrom(response) } })).status).toBe(200);
});

test("missing providers cannot silently enable developer sign-in", () => {
  const cookies = createAuthCookies({
    repository: "csk-ops",
    origin: new URL(origin),
    cookieSecret: crypto.randomUUID(),
  });
  expect(() => createAccess({ hub: undefined, cookies })).toThrow("Missing sign-in provider");
});

/** Real HTTP entry points and a fake GitHub, with no Hub discovery or requests. */
function githubApp(
  membership: "active" | "pending" | "missing" | "failed" = "active",
  withHub = false,
  now = Date.now,
  readDiagnostics?: ReadDiagnostics,
  reloadFeatures?: FeaturePoller["reload"],
  environment = "staging",
) {
  const calls: string[] = [];
  let challenge = "";
  const github = createGitHub(
    { origin: new URL(origin), clientId: "ops", clientSecret: "secret" },
    (async (input, init) => {
      const address = new URL(input instanceof Request ? input.url : input);
      calls.push(address.href);
      if (address.pathname === "/login/oauth/access_token") {
        const body = new URLSearchParams(init?.body?.toString());
        expect(body.get("client_secret")).toBe("secret");
        expect(body.get("redirect_uri")).toBe(origin + "/api/auth/github/callback");
        expect(
          Buffer.from(
            await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body.get("code_verifier")!)),
          ).toString("base64url"),
        ).toBe(challenge);
        return Response.json({ access_token: "sensitive-token", token_type: "bearer" });
      }
      expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer sensitive-token");
      if (address.pathname === "/user") return Response.json({ id: 12345, login: "operator-name" });
      expect(address.pathname).toBe("/orgs/chalmers-choir/teams/webmasters-active/memberships/operator-name");
      if (membership === "missing") return new Response(null, { status: 404 });
      if (membership === "failed") return new Response(null, { status: 503 });
      return Response.json({ state: membership, role: "member" });
    }) as typeof fetch,
    now,
  );
  const hub: Hub | undefined = withHub
    ? {
        issuer,
        begin: async () => ({
          url: "https://hub.example.test/authorize",
          transaction: { verifier: "v".repeat(43), state, nonce: "n".repeat(43), startedAt: now() },
        }),
        finish: async () => ({
          id: "user-1",
          identity: { issuer, subject: "user-1" },
          name: "Hub Admin",
          allowed: true,
        }),
      }
    : undefined;
  const settings = {
    cookieSecret: "a-cookie-secret-of-32-characters",
    origin: new URL(origin),
    repository: "csk-ops",
  };
  const cookies = createAuthCookies(settings, now);
  const operator = {
    github,
    cookies: createAuthCookies({ ...settings, sessionLifetimeMs: operatorSessionLifetimeMs }, now),
  };
  const access = createAccess({ hub, operator, cookies, now });
  const app = createApp({
    runtime: { version: "test", environment },
    access,
    readOverview: async () => sampleOverview(),
    origin,
    readDiagnostics,
    reloadFeatures,
  });
  const operatorApp = new Hono<AccessEnv>();
  operatorApp.use(access.requireViewer, access.requireOperator);
  operatorApp.get("/", (c) => c.text("Operator only"));
  const request = (path: string, cookie = "", init: RequestInit = {}) =>
    app.request(origin + path, { ...init, headers: { cookie, ...(init.headers as Record<string, string>) } });
  const operatorRequest = (cookie: string) => operatorApp.request(origin + "/", { headers: { cookie } });
  async function begin() {
    const response = await request("/api/auth/github/sign-in?returnTo=%2Fcsk-bookie%23staging");
    const url = new URL(response.headers.get("location")!);
    expect(url.origin).toBe("https://github.com");
    expect(url.searchParams.get("scope")).toBe("read:org");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("redirect_uri")).toBe(origin + "/api/auth/github/callback");
    challenge = url.searchParams.get("code_challenge")!;
    return { state: url.searchParams.get("state")!, cookie: cookieFrom(response) };
  }
  return { begin, request, operatorRequest, calls, cookies };
}

test("GitHub operator signs in without Hub, and the session carries only the verified identity", async () => {
  const { begin, request, operatorRequest, cookies } = githubApp();
  expect(await (await request("/api/auth/providers")).json()).toEqual({ hub: false, github: true, local: false });
  const login = await begin();
  const response = await request(`/api/auth/github/callback?code=code&state=${login.state}`, login.cookie);
  expect(response.headers.get("location")).toBe("/csk-bookie#staging");
  const cookie = cookieFrom(response);
  const session = await (await request("/api/session", cookie)).json();
  expect(session).toMatchObject({ name: "operator-name", role: "operator" });
  expect(session).toMatchObject({
    tools: [{ url: "https://grafana.chalmerssangkor.se" }, { url: "https://mailpit.chalmerssangkor.se" }],
  });
  expect((await operatorRequest(cookie)).status).toBe(200);
  const raw = cookies.read("session", cookie)!;
  const payload = Buffer.from(raw.split(".")[0]!, "base64url").toString();
  expect(JSON.parse(payload).data).toMatchObject({ id: "github:12345", provider: "github", team: "webmasters-active" });
  expect(payload).not.toContain("sensitive-token");
  expect(
    (await request("/api/auth/sign-out", cookie, { method: "POST", headers: { origin } })).headers
      .getSetCookie()
      .join(),
  ).toContain("session=; Max-Age=0");
});

test("GitHub rejects nonmembers, pending invitations and unavailable authorization", async () => {
  for (const membership of ["missing", "pending", "failed"] as const) {
    const { begin, request } = githubApp(membership);
    const login = await begin();
    const response = await request(`/api/auth/github/callback?code=code&state=${login.state}`, login.cookie);
    expect(response.headers.get("location")).toBe(membership === "failed" ? "/?sign-in=failed" : "/?sign-in=refused");
    expect(cookieFrom(response)).toBe("");
  }
});

test("wrong state or provider mismatch never contacts GitHub or grants a session", async () => {
  const { begin, request, calls } = githubApp("active", true);
  const login = await begin();
  for (const path of [
    "/api/auth/github/callback?code=code&state=wrong",
    `/api/auth/callback?code=code&state=${login.state}`,
  ]) {
    const response = await request(path, login.cookie);
    expect(response.headers.get("location")).toBe("/?sign-in=failed");
    expect(cookieFrom(response)).toBe("");
  }
  const hubLogin = await request("/api/auth/sign-in");
  expect(cookieFrom(await request(`/api/auth/github/callback?code=code&state=${state}`, cookieFrom(hubLogin)))).toBe(
    "",
  );
  expect(calls).toEqual([]);
});

test("Hub admins remain viewers and cannot use operator-only routes", async () => {
  const { request, operatorRequest, cookies } = githubApp("active", true);
  expect(await (await request("/api/auth/providers")).json()).toEqual({ hub: true, github: true, local: false });
  const started = await request("/api/auth/sign-in");
  const response = await request(`/api/auth/callback?code=code&state=${state}`, cookieFrom(started));
  const cookie = cookieFrom(response);
  expect(await (await request("/api/session", cookie)).json()).toEqual({ name: "Hub Admin", role: "viewer" });
  expect((await operatorRequest(cookie)).status).toBe(403);
  // A cookie issued by the old implementation has no provider or role and requires fresh sign-in.
  const legacy = cookies.set(
    "session",
    cookies.seal("session", { id: "user-1", name: "Hub Admin", identity: { issuer, subject: "user-1" } }),
  );
  expect((await request("/api/session", legacy.split(";")[0]!)).status).toBe(401);
});

test("GitHub operator expires at four hours without renewing or becoming a viewer", async () => {
  let time = Date.now();
  const { begin, request, operatorRequest } = githubApp("active", true, () => time);
  const login = await begin();
  const response = await request(`/api/auth/github/callback?code=code&state=${login.state}`, login.cookie);
  expect(response.headers.getSetCookie().join()).toContain("Max-Age=14400");
  const cookie = cookieFrom(response);
  time += 4 * 60 * 60 * 1000 - 1;
  const last = await request("/api/session", cookie);
  expect(last.status).toBe(200);
  expect(last.headers.getSetCookie()).toEqual([]);
  expect((await operatorRequest(cookie)).status).toBe(200);
  time += 1;
  expect((await request("/api/session", cookie)).status).toBe(401);
  expect((await operatorRequest(cookie)).status).toBe(401);
  const started = await request("/api/auth/sign-in");
  const hubResponse = await request(`/api/auth/callback?code=code&state=${state}`, cookieFrom(started));
  expect(hubResponse.headers.getSetCookie().join()).toContain("Max-Age=43200");
  const hubCookie = cookieFrom(hubResponse);
  time += 4 * 60 * 60 * 1000;
  expect((await request("/api/session", hubCookie)).status).toBe(200);
  expect((await operatorRequest(hubCookie)).status).toBe(403);
});

test("diagnostics routes are GitHub-operator-only and accept only fixed targets and read IDs", async () => {
  const calls: string[] = [];
  const { begin, request } = githubApp("active", true, Date.now, async (app, environment, kind) => {
    calls.push(app + "/" + environment + "/" + kind);
    return { state: "unconfigured" };
  });
  const route = "/api/diagnostics/klokkylen/staging/storage";
  expect((await request(route)).status).toBe(401);
  const viewer = cookieFrom(await signIn(request));
  expect((await request(route, viewer)).status).toBe(403);
  expect((await request("/api/overview", viewer)).status).toBe(200);
  expect(calls).toEqual([]);
  const login = await begin();
  const operator = cookieFrom(await request(`/api/auth/github/callback?code=code&state=${login.state}`, login.cookie));
  const answer = await request(route, operator);
  expect(answer.status).toBe(200);
  expect(await answer.json()).toEqual({ state: "unconfigured" });
  expect(answer.headers.get("cache-control")).toBe("no-store");
  for (const invalid of [
    "/api/diagnostics/csk-ops/staging/storage",
    "/api/diagnostics/unknown/staging/storage",
    "/api/diagnostics/klokkylen/preview/storage",
    "/api/diagnostics/klokkylen/staging/cleanup",
  ])
    expect((await request(invalid, operator)).status).toBe(404);
  expect((await request(route, operator, { method: "POST", headers: { origin } })).status).toBe(404);
  for (const app of ["csk-hub", "csk-bookie", "chalmers-sangkor", "utantill"]) {
    expect((await request(`/api/diagnostics/${app}/staging/feature-health`, viewer)).status).toBe(403);
    expect((await request(`/api/diagnostics/${app}/staging/feature-health`, operator)).status).toBe(200);
  }
  expect(calls).toEqual([
    "klokkylen/staging/storage",
    "csk-hub/staging/feature-health",
    "csk-bookie/staging/feature-health",
    "chalmers-sangkor/staging/feature-health",
    "utantill/staging/feature-health",
  ]);
});

test("only same-origin GitHub operators may reload fixed targets owned by their Ops tier", async () => {
  for (const environment of ["staging", "production"]) {
    const calls: string[] = [];
    const { begin, request } = githubApp(
      "active",
      true,
      Date.now,
      undefined,
      async (app, tier) => {
        calls.push(`${app}/${tier}`);
        return { state: "fresh", checkedAt: new Date().toISOString(), reused: false };
      },
      environment,
    );
    const route = (tier: string, app = "klokkylen") => `/api/diagnostics/${app}/${tier}/feature-health/reload`;
    const init = { method: "POST", headers: { origin, "content-type": "application/json" }, body: "{}" };
    expect((await request(route(environment), "", init)).status).toBe(401);
    const viewer = cookieFrom(await signIn(request));
    expect((await request(route(environment), viewer, init)).status).toBe(403);
    const login = await begin();
    const operator = cookieFrom(
      await request(`/api/auth/github/callback?code=code&state=${login.state}`, login.cookie),
    );
    expect(
      (
        await request(route(environment), operator, {
          ...init,
          headers: { ...init.headers, origin: "https://other.example.test" },
        })
      ).status,
    ).toBe(403);
    expect((await request(route(environment), operator)).status).toBe(404);
    expect((await request(route(environment, "unknown"), operator, init)).status).toBe(404);
    expect((await request(route("preview"), operator, init)).status).toBe(404);
    expect((await request(route(environment === "staging" ? "production" : "staging"), operator, init)).status).toBe(
      403,
    );
    expect(calls).toEqual([]);
    const result = await request(route(environment), operator, init);
    expect(result.status).toBe(200);
    expect(result.headers.get("cache-control")).toBe("no-store");
    expect(await result.json()).toMatchObject({ state: "fresh", reused: false });
    expect((await request(route("development"), operator, init)).status).toBe(environment === "staging" ? 200 : 403);
    expect(calls).toEqual(
      environment === "staging" ? ["klokkylen/staging", "klokkylen/development"] : ["klokkylen/production"],
    );
  }
});

test("public browser exception reports use only trusted origin and sanitized fields without a session", async () => {
  const request = start();
  const write = spyOn(log, "error").mockImplementation(() => {});
  const report = { kind: "TypeError", asset: 42, line: 5, column: 8 };
  const send = (value: unknown, headers = {}) =>
    request("/api/browser-errors", "", {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json", ...headers },
      body: JSON.stringify(value),
    });
  try {
    expect((await send(report)).status).toBe(204);
    expect((await send(report, { Origin: "https://elsewhere.example.test" })).status).toBe(403);
    expect((await send(report, { "Sec-Fetch-Site": "cross-site" })).status).toBe(403);
    expect((await send({ kind: "TypeError", message: "private message" })).status).toBe(400);
    expect((await send(report, { "Content-Type": "text/plain" })).status).toBe(415);
    expect((await send({ kind: "Error", message: "x".repeat(1024) })).status).toBe(413);
    expect(write).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledWith("browser.error", report);
    expect((await request("/api/overview")).status).toBe(401);
  } finally {
    write.mockRestore();
  }
});
