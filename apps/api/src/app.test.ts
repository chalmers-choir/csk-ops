import { expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { applicationAuth, createAuthCookies } from "@chalmers-choir/auth";
import { createApp } from "./app";
import { createAccess } from "./auth/access";
import { hasAccess, type Hub, type HubUser } from "./auth/hub";
import { sampleOverview } from "./sample";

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
  expect(await (await request("/api/session", cookie)).json()).toEqual({ name: "Test Person" });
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

test("missing Hub cannot silently enable developer sign-in", () => {
  const cookies = createAuthCookies({
    repository: "csk-ops",
    origin: new URL(origin),
    cookieSecret: crypto.randomUUID(),
  });
  expect(() => createAccess({ hub: undefined, cookies })).toThrow("Missing Hub sign-in");
});
