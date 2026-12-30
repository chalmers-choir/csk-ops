import { expect, test } from "bun:test";
import { createApp } from "./app";
import { createAccess } from "./auth/access";
import { createHub } from "./auth/hub";
import { readConfig } from "./config";
import { sampleOverview } from "./sample";

const complete = {
  NODE_ENV: "production",
  ENVIRONMENT: "staging",
  APP_VERSION: "1.0.0",
  APP_ORIGIN: "https://staging-ops.chalmerssangkor.se",
  OIDC_CLIENT_ID: "ops",
  OIDC_CLIENT_SECRET: "client-secret",
  COOKIE_SECRET: "a-cookie-secret-of-32-characters",
  LOKI_URL: "http://loki:3100",
};

test("Ops uses the environment's Hub binding with its separate cookie and Loki settings", () => {
  const config = readConfig(complete);
  expect(config).toMatchObject({
    auth: { local: false, sessionLifetimeMs: 43200000, status: "✓ Hub sign-in" },
    runtime: { mode: "deployed", origin: complete.APP_ORIGIN, version: "1.0.0", environment: "staging" },
    health: { version: "1.0.0", environment: "staging" },
    lokiUrl: complete.LOKI_URL,
  });
  expect(config.auth.config?.expectedIssuer).toBe("https://staging-portal.chalmerssangkor.se/api/auth");
  expect(config.auth.cookies.name("session")).toBe("__Host-csk-ops_session");
  expect(() => readConfig({ ...complete, APP_ORIGIN: "https://staging-bookie.chalmerssangkor.se" })).toThrow(
    "APP_ORIGIN",
  );
  expect(() => readConfig({ ...complete, OIDC_ISSUER: "https://portal.chalmerssangkor.se/api/auth" })).toThrow(
    "OIDC_ISSUER",
  );
  expect(() => readConfig({ ...complete, HUB_ISSUER: "https://portal.chalmerssangkor.se/api/auth" })).toThrow(
    "HUB_ISSUER",
  );
  expect(
    readConfig({ ...complete, OIDC_ISSUER: "https://staging-portal.chalmerssangkor.se/api/auth" }).auth.config,
  ).toBeDefined();
  expect(() => readConfig({ ...complete, LOKI_URL: "" })).toThrow("LOKI_URL");
  expect(() => readConfig({ ...complete, ENVIRONMENT: "preview" })).toThrow("ENVIRONMENT");
});

test("deployed Ops cannot start without a provider, including a development deployment", () => {
  expect(() =>
    readConfig({ NODE_ENV: "production", ENVIRONMENT: "development", APP_ORIGIN: "http://127.0.0.1:5176" }),
  ).toThrow("APP_ORIGIN");
  expect(() => readConfig({ ...complete, OIDC_CLIENT_SECRET: "" })).toThrow("OIDC_CLIENT_SECRET");
  expect(() => readConfig({ ...complete, NODE_ENV: "development", OIDC_CLIENT_SECRET: "" })).toThrow("ENVIRONMENT");
});

test("local development works with an ephemeral key, but never a hosted origin", () => {
  const config = readConfig({ NODE_ENV: "development" });
  expect(config.auth).toMatchObject({ local: true, sessionLifetimeMs: 43200000, status: "✗ Hub sign-in disabled" });
  expect(config.auth.origin.origin).toBe("http://127.0.0.1:5176");
  expect(config.runtime).toMatchObject({
    mode: "local",
    origin: "http://127.0.0.1:5176",
    environment: "development",
    version: "dev",
  });
  expect(config.runtime.port).toBeUndefined();
  expect(config.health).toEqual({ version: "dev" });
  expect(config.localSignIn).toBe(true);
  expect(config.auth.cookies.name("session")).toBe("csk-ops_session");
  expect(() => readConfig({ NODE_ENV: "development", APP_ORIGIN: "https://ops.example.test" })).toThrow();
  expect(() =>
    readConfig({ NODE_ENV: "production", APP_ORIGIN: "http://127.0.0.1:5176", ENVIRONMENT: "development" }),
  ).toThrow();
});

test("GitHub can be configured without Hub; both may be configured together", () => {
  const { OIDC_CLIENT_ID, OIDC_CLIENT_SECRET, ...withoutHub } = complete;
  const github = { GITHUB_CLIENT_ID: "github-client", GITHUB_CLIENT_SECRET: "github-secret" };
  const config = readConfig({ ...withoutHub, ...github });
  expect(
    readConfig({ ...withoutHub, ...github, OIDC_ISSUER: "https://staging-portal.chalmerssangkor.se/api/auth" }).auth
      .config,
  ).toBeUndefined();
  expect(config.auth.config).toBeUndefined();
  expect(config.github).toMatchObject({ clientId: "github-client", clientSecret: "github-secret" });
  expect(config.localSignIn).toBe(false);
  expect(readConfig({ ...complete, ...github }).auth.config).toBeDefined();
  expect(readConfig({ ...complete, GITHUB_CLIENT_ID: "", GITHUB_CLIENT_SECRET: "" }).github).toBeUndefined();
  expect(() => readConfig({ ...complete, ...github, GITHUB_CLIENT_SECRET: "" })).toThrow("GITHUB_CLIENT_SECRET");
  expect(() => readConfig({ ...complete, ...github, GITHUB_CLIENT_SECRET: complete.COOKIE_SECRET })).toThrow(
    "COOKIE_SECRET",
  );
  expect(() => readConfig(withoutHub)).toThrow("Configure Hub or GitHub sign-in");
  expect(() => readConfig({ NODE_ENV: "development", LOKI_URL: "http://loki:3100" })).toThrow(
    "Configure Hub or GitHub sign-in",
  );
});

function appFor(config: ReturnType<typeof readConfig>) {
  return createApp({
    runtime: config.health,
    access: createAccess({
      hub: createHub(config.auth),
      cookies: config.auth.cookies,
      localSignIn: config.localSignIn,
    }),
    readOverview: async () => sampleOverview(),
  });
}

test("deployed DEV, staging and production retain their public health shape without sample login", async () => {
  for (const [environment, prefix] of [
    ["development", "dev-"],
    ["staging", "staging-"],
    ["production", ""],
  ] as const) {
    const config = readConfig({
      ...complete,
      ENVIRONMENT: environment,
      APP_ORIGIN: `https://${prefix}ops.chalmerssangkor.se`,
      APP_VERSION: environment === "development" ? "dev-abc123" : "1.0.0",
      PORT: "3104",
    });
    expect(config.runtime.mode).toBe("deployed");
    expect(config.runtime.port).toBe(3104);
    expect(config.auth.local).toBe(false);
    expect(config.auth.config?.expectedIssuer).toBe(`https://${prefix}portal.chalmerssangkor.se/api/auth`);
    expect(config.localSignIn).toBe(false);
    expect(config.auth.cookies.name("session")).toBe("__Host-csk-ops_session");
    const app = appFor(config);
    expect(await (await app.request("/api/health")).json()).toEqual({
      status: "ok",
      version: config.runtime.version,
      environment,
    });
    expect((await app.request("/api/overview")).status).toBe(401);
  }
});

test("local and explicit test mode retain loopback-only sample sign-in and health metadata", async () => {
  const local = readConfig({ NODE_ENV: "development", ENVIRONMENT: "", APP_VERSION: "", PORT: "" });
  expect(await (await appFor(local).request("/api/health")).json()).toEqual({ status: "ok", version: "dev" });
  const fixture = readConfig({
    NODE_ENV: "test",
    ENVIRONMENT: "test",
    APP_ORIGIN: "http://127.0.0.1:4180",
    COOKIE_SECRET: complete.COOKIE_SECRET,
  });
  expect(fixture.runtime.mode).toBe("test");
  expect(fixture.localSignIn).toBe(true);
  const app = appFor(fixture);
  expect(await (await app.request("/api/health")).json()).toEqual({
    status: "ok",
    version: "dev",
    environment: "test",
  });
  expect((await app.request("/api/auth/sign-in")).headers.get("Set-Cookie")).toContain("csk-ops_session=");
});

test("invalid common settings are rejected before serving traffic", () => {
  for (const PORT of ["0", "65536", "-1", "3000.5", "1e3", "text"])
    expect(() => readConfig({ ...complete, PORT })).toThrow("PORT");
  expect(() => readConfig({ ...complete, NODE_ENV: "" })).toThrow("NODE_ENV");
  expect(() => readConfig({ ...complete, APP_VERSION: "" })).toThrow("APP_VERSION");
  expect(() => readConfig({ ...complete, APP_VERSION: " latest " })).toThrow("APP_VERSION");
  expect(() => readConfig({ ...complete, ENVIRONMENT: "" })).toThrow("ENVIRONMENT");
  expect(() => readConfig({ ...complete, APP_ORIGIN: "" })).toThrow("APP_ORIGIN");
  expect(() => readConfig({ ...complete, APP_ORIGIN: complete.APP_ORIGIN + "/" })).toThrow("APP_ORIGIN");
  // Ops has no disposable production-image fixture: neither of these loopback origins grants local privileges.
  for (const ENVIRONMENT of ["development", "test"])
    expect(() => readConfig({ ...complete, ENVIRONMENT, APP_ORIGIN: "http://127.0.0.1:5176" })).toThrow();
});

test("diagnostic service credentials cannot reuse the Hub login or cookie credentials", () => {
  for (const client of [
    { clientId: complete.OIDC_CLIENT_ID, clientSecret: "independent" },
    { clientId: "independent", clientSecret: complete.OIDC_CLIENT_SECRET },
    { clientId: "independent", clientSecret: complete.COOKIE_SECRET },
  ])
    expect(() => readConfig({ ...complete, DIAGNOSTICS_CLIENTS: JSON.stringify({ staging: client }) })).toThrow(
      "DIAGNOSTICS_CLIENTS",
    );
});
