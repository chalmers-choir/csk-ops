import { expect, test } from "bun:test";
import { readConfig } from "./config";

const complete = {
  NODE_ENV: "production",
  ENVIRONMENT: "staging",
  APP_VERSION: "1.0.0",
  APP_ORIGIN: "https://ops.example.test",
  OIDC_ISSUER: "https://hub.example.test/api/auth",
  OIDC_CLIENT_ID: "ops",
  OIDC_CLIENT_SECRET: "client-secret",
  COOKIE_SECRET: "a-cookie-secret-of-32-characters",
  LOKI_URL: "http://loki:3100",
};

test("a complete deployment starts", () => {
  expect(readConfig(complete)).toMatchObject({ local: false, runtime: { version: "1.0.0", environment: "staging" } });
});

test("a deployment never starts without sign-in, whatever ENVIRONMENT says", () => {
  expect(() => readConfig({ ENVIRONMENT: "development" })).toThrow("Missing APP_ORIGIN");
  expect(() => readConfig({ ...complete, OIDC_CLIENT_SECRET: "" })).toThrow("Missing OIDC_CLIENT_SECRET");
  expect(() => readConfig({ ...complete, APP_ORIGIN: "http://ops.example.test" })).toThrow("https");
});

test("an error names the variable, not its value", () => {
  expect(() => readConfig({ ...complete, COOKIE_SECRET: "hunter2" })).toThrow(/^COOKIE_SECRET: (?!.*hunter2)/);
});

test("cookie secret must not equal the Hub client secret", () => {
  expect(() => readConfig({ ...complete, OIDC_CLIENT_SECRET: complete.COOKIE_SECRET })).toThrow("COOKIE_SECRET");
  expect(() =>
    readConfig({ ...complete, NODE_ENV: "development", OIDC_CLIENT_SECRET: complete.COOKIE_SECRET }),
  ).toThrow("COOKIE_SECRET");
});

test("invalid deployed issuer cannot be used", () => {
  for (const OIDC_ISSUER of [
    "https://hub.example.test/api/auth?unexpected=1",
    "https://name@hub.example.test/api/auth",
  ]) {
    expect(() => readConfig({ ...complete, OIDC_ISSUER })).toThrow("OIDC_ISSUER");
  }
});

test("local development still works with an ephemeral secret", () => {
  expect(readConfig({ NODE_ENV: "development" })).toMatchObject({ local: true });
});
