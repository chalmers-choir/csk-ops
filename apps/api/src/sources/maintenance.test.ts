import { expect, test } from "bun:test";
import { type MaintenanceCommand } from "@csk-ops/shared/maintenance";
import { addressOf } from "@csk-ops/shared/targets";
import { createMaintenanceGateway } from "./maintenance";

const app = "chalmers-sangkor";
const environment = "staging";
const version = "1.2.3";
const runtime = { appId: app, environment, version } as const;
const command: MaintenanceCommand = {
  id: "storage-cleanup",
  group: "Storage",
  label: "Clean up",
  effect: "write",
  change: "Delete eligible managed files.",
  destructive: true,
  environments: [environment],
  parameters: [],
  metricKeys: ["deleted", "failed", "detached"],
};
const extraCommand: MaintenanceCommand = {
  id: "count-records",
  group: "Database",
  label: "Count records",
  effect: "read",
  destructive: false,
  parameters: [],
  environments: [environment],
  metricKeys: ["count"],
};
const issuer = addressOf("csk-hub", environment) + "/api/auth";
const resource = addressOf(app, environment);
const credentials = {
  staging: { clientId: "staging-operator", clientSecret: "fictional-secret" },
  production: { clientId: "must-never-use", clientSecret: "must-never-use" },
};
const expected = { app, environment, expectedVersion: version, command } as const;
const scopes = { catalog: `api:${app}.diagnostics.read`, cleanup: `api:${app}.maintenance.storage-cleanup.run` };

test("same-tier fixed service clients use separate scopes; only the exact command is dispatched with server actor and request ID", async () => {
  const requested: string[] = [];
  const scopesGranted: string[] = [];
  const requestId = crypto.randomUUID();
  const gateway = createMaintenanceGateway("staging", credentials, async (url, init) => {
    expect(init.redirect).toBe("error");
    requested.push(url);
    if (url === issuer + "/.well-known/openid-configuration")
      return Response.json({ issuer, token_endpoint: issuer + "/token" });
    if (url === issuer + "/token") {
      const form = new URLSearchParams(String(init.body));
      expect(form.get("resource")).toBe(resource);
      expect(atob(new Headers(init.headers).get("authorization")!.slice(6)).split(":").map(decodeURIComponent)).toEqual(
        ["staging-operator", "fictional-secret"],
      );
      const scope = form.get("scope")!;
      scopesGranted.push(scope);
      return Response.json({ access_token: scope, token_type: "Bearer", expires_in: 300 });
    }
    if (url === resource + "/api/ops/maintenance/") {
      expect(new Headers(init.headers).get("authorization")).toBe("Bearer " + scopes.catalog);
      expect(init.method ?? "GET").toBe("GET");
      return Response.json({ runtime, commands: [command, extraCommand] });
    }
    const id = url.endsWith("/count-records/") ? extraCommand.id : command.id;
    expect(url).toBe(resource + "/api/ops/maintenance/" + id + "/");
    expect(init.method).toBe("POST");
    expect(new Headers(init.headers).get("authorization")).toBe(`Bearer api:${app}.maintenance.${id}.run`);
    expect(JSON.parse(String(init.body))).toEqual({ requestId, expectedVersion: version, actorId: "github:1234" });
    return Response.json({
      runtime,
      commandId: id,
      requestId,
      outcome: "partial",
      startedAt: new Date().toISOString(),
      reportedAt: new Date().toISOString(),
      values: id === extraCommand.id ? { count: 4 } : { deleted: 2, failed: 1, detached: 3 },
    });
  });
  expect(await gateway.readCatalog(app, "production")).toEqual({ state: "unconfigured" });
  expect(await gateway.execute({ ...expected, environment: "production" }, requestId, "github:1234")).toMatchObject({
    state: "not-sent",
    reason: "grant-unavailable",
  });
  expect(requested).toEqual([]);
  expect(await gateway.readCatalog(app, environment)).toEqual({
    state: "available",
    catalog: { runtime, commands: [command, extraCommand] },
  });
  expect(scopesGranted).toEqual([scopes.catalog]);
  const answer = await gateway.execute(expected, requestId, "github:1234");
  expect(answer).toMatchObject({
    state: "reported",
    report: { outcome: "partial", values: { deleted: 2, failed: 1, detached: 3 } },
  });
  expect(scopesGranted).toEqual([scopes.catalog, scopes.cleanup]);
  expect(requested.filter((url) => url.endsWith("/storage-cleanup/"))).toHaveLength(1);
  const extra = await gateway.execute({ ...expected, command: extraCommand }, requestId, "github:1234");
  expect(extra).toMatchObject({ state: "reported", report: { commandId: "count-records", values: { count: 4 } } });
  expect(scopesGranted).toEqual([scopes.catalog, scopes.cleanup, `api:${app}.maintenance.count-records.run`]);
});

test("grant failures are not sent, structured receiver refusals are safe, but malformed results and lost responses are unknown", async () => {
  for (const problem of [
    "grant",
    "busy",
    "malformed",
    "timeout",
    "wrong-target",
    "unknown",
    "wrong-command",
  ] as const) {
    let posts = 0;
    const requestId = crypto.randomUUID();
    const gateway = createMaintenanceGateway("staging", credentials, async (url, init) => {
      if (url === issuer + "/.well-known/openid-configuration")
        return Response.json({ issuer, token_endpoint: issuer + "/token" });
      if (url === issuer + "/token")
        return problem === "grant"
          ? Response.json({ error: "invalid_scope" }, { status: 400 })
          : Response.json({ access_token: "write", token_type: "Bearer", expires_in: 300 });
      expect(url).toBe(resource + "/api/ops/maintenance/storage-cleanup/");
      expect(init.method).toBe("POST");
      posts++;
      if (problem === "timeout") throw Error("Timeout");
      if (problem === "busy") return Response.json({ code: "busy" }, { status: 409 });
      return Response.json({
        runtime: problem === "wrong-target" ? { ...runtime, environment: "production" } : runtime,
        commandId: problem === "wrong-command" ? "count-records" : "storage-cleanup",
        requestId,
        outcome: problem === "unknown" ? "unknown" : "succeeded",
        startedAt: new Date().toISOString(),
        reportedAt: new Date().toISOString(),
        ...(problem === "malformed"
          ? { values: { deleted: 1, failed: 0, secret: "private" } }
          : problem === "unknown"
            ? {}
            : { values: { deleted: 1, failed: 0, detached: 0 } }),
      });
    });
    const answer = await gateway.execute(expected, requestId, "github:1234");
    expect(posts).toBe(problem === "grant" ? 0 : 1);
    if (problem === "grant") expect(answer).toEqual({ state: "not-sent", requestId, reason: "grant-unavailable" });
    else if (problem === "busy") expect(answer).toEqual({ state: "rejected", requestId, reason: "busy" });
    else if (problem === "unknown") expect(answer).toMatchObject({ state: "reported", report: { outcome: "unknown" } });
    else expect(answer).toEqual({ state: "unknown", requestId });
  }
});

test("catalog rejects ambiguous and inconsistent metadata for any command", async () => {
  for (const commands of [
    [command, command],
    [{ ...extraCommand, destructive: true }],
    [{ ...extraCommand, change: "Changes data" }],
    [{ ...command, change: undefined }],
    [{ ...command, id: "../other" }],
    [{ ...command, parameters: ["value"] }],
  ]) {
    const gateway = createMaintenanceGateway("staging", credentials, async (url) => {
      if (url === issuer + "/.well-known/openid-configuration")
        return Response.json({ issuer, token_endpoint: issuer + "/token" });
      if (url === issuer + "/token")
        return Response.json({ access_token: "read", token_type: "Bearer", expires_in: 300 });
      return Response.json({ runtime, commands });
    });
    expect(await gateway.readCatalog(app, environment)).toEqual({ state: "unavailable" });
  }
});
