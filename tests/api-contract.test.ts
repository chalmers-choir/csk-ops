import { expect, test } from "bun:test";
import { createApp } from "../apps/api/src/app";
import { createAccess } from "../apps/api/src/auth/access";
import { createGitHub } from "../apps/api/src/auth/github";
import { readConfig } from "../apps/api/src/config";
import { sampleOverview } from "../apps/api/src/sample";
import { createClient } from "../apps/web/src/api/generated/client";
import {
  getDiagnostics,
  getHealth,
  getOverview,
  getSession,
  reloadFeatures,
} from "../apps/web/src/api/generated/sdk.gen";
import { overviewSchema } from "../shared/overview";

test("generated browser operations use the mounted Ops API and existing session and operator guards", async () => {
  const origin = "http://127.0.0.1:4180";
  const issuer = "https://hub.example.test/api/auth";
  const { auth } = readConfig({ NODE_ENV: "development", APP_ORIGIN: origin });
  const cookies = auth.cookies;
  const github = createGitHub({ origin: new URL(origin), clientId: "test", clientSecret: "test" });
  async function unused(): Promise<never> {
    throw new Error("This test never contacts an external service");
  }
  const access = createAccess({
    hub: { issuer, begin: unused, finish: unused },
    cookies,
    operator: { github, cookies },
  });
  const app = createApp({
    runtime: { version: "test", environment: "staging" },
    access,
    readOverview: async () => sampleOverview(),
    readDiagnostics: async () => ({ state: "unconfigured" }),
    origin,
  });
  const client = createClient({
    baseUrl: origin,
    fetch: ((input: Request) => app.fetch(input)) as typeof fetch,
  });
  expect((await getHealth({ client })).data).toEqual({ status: "ok", version: "test", environment: "staging" });
  expect((await getSession({ client })).response?.status).toBe(401);
  const path = { app: "klokkylen", environment: "staging" } as const;
  expect((await getDiagnostics({ client, path: { ...path, kind: "storage" } })).response?.status).toBe(401);
  const session = (user: object) => cookies.set("session", cookies.seal("session", user)).split(";")[0]!;
  client.setConfig({
    headers: {
      cookie: session({
        provider: "hub",
        role: "viewer",
        id: "viewer",
        name: "Hub Admin",
        identity: { issuer, subject: "viewer" },
      }),
    },
  });
  expect((await getSession({ client })).data).toEqual({ name: "Hub Admin", role: "viewer" });
  expect(overviewSchema.safeParse((await getOverview({ client })).data).success).toBe(true);
  expect((await getDiagnostics({ client, path: { ...path, kind: "storage" } })).response?.status).toBe(403);
  client.setConfig({
    headers: {
      cookie: session({ provider: "github", role: "operator", id: "github:123", name: "Operator", team: github.team }),
    },
  });
  expect((await getDiagnostics({ client, path: { ...path, kind: "storage" } })).data).toEqual({
    state: "unconfigured",
  });
  expect((await reloadFeatures({ client, path, body: {} })).response?.status).toBe(403);
  expect((await reloadFeatures({ client, path, body: {}, headers: { origin } })).response?.status).toBe(503);
});
