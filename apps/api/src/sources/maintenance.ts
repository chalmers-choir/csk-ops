import { createServiceClient } from "@chalmers-choir/api";
import { fetchWithRequestId } from "@chalmers-choir/logging";
import {
  actorIdPattern,
  intentIdPattern,
  storageCleanupCommand,
  type ExecutionAnswer,
  type MaintenanceCatalogAnswer,
  type MaintenanceCommand,
  type MaintenanceTarget,
} from "@csk-ops/shared/maintenance";
import { addressOf, apps, environments, isAppId, type AppId, type Environment } from "@csk-ops/shared/targets";
import * as z from "zod";
import { boundedJson, type readDiagnosticsClients } from "./diagnostics";
import { pollEnvironments } from "./feature-policy";

const safeVersion = z.string().regex(/^[a-zA-Z0-9._+-]{1,128}$/);
const targetRuntime = z.object({
  appId: z.custom<AppId>((value) => typeof value === "string" && isAppId(value)),
  environment: z.enum(environments),
  version: safeVersion,
});
const text = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine(
      (value) =>
        value.trim() === value &&
        [...value].every((character) => character.charCodeAt(0) >= 32 && character.charCodeAt(0) !== 127),
    );
const metricKey = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/);
const descriptor = z.object({
  id: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/),
  group: text(64),
  label: text(160),
  effect: z.enum(["read", "write"]),
  change: text(512).optional(),
  destructive: z.boolean(),
  environments: z
    .array(z.enum(environments))
    .min(1)
    .max(3)
    .refine((items) => new Set(items).size === items.length),
  parameters: z.tuple([]),
  metricKeys: z
    .array(metricKey)
    .min(1)
    .max(16)
    .refine((items) => new Set(items).size === items.length),
});
const supported = descriptor.extend({
  id: z.literal(storageCleanupCommand),
  effect: z.literal("write"),
  change: text(512),
  destructive: z.literal(true),
});
const catalogSchema = z.object({
  runtime: targetRuntime,
  commands: z
    .array(descriptor)
    .max(32)
    .refine((commands) => new Set(commands.map(({ id }) => id)).size === commands.length),
});
const resultSchema = z
  .object({
    runtime: targetRuntime,
    commandId: z.literal(storageCleanupCommand),
    requestId: z.string().regex(intentIdPattern),
    outcome: z.enum(["succeeded", "partial", "failed", "unknown"]),
    startedAt: z.iso.datetime(),
    reportedAt: z.iso.datetime(),
    values: z.record(metricKey, z.union([z.number(), z.boolean(), z.null()])).optional(),
  })
  .refine(({ outcome, values }) => (outcome === "unknown" ? values === undefined : values !== undefined));

const rejectionStatus = {
  "invalid-request": 400,
  "not-found": 404,
  "request-conflict": 409,
  "version-mismatch": 409,
  busy: 409,
  capacity: 503,
  "audit-unavailable": 503,
  invalid_token: 401,
  insufficient_scope: 403,
  hub_unavailable: 503,
} as const;
const rejection = z.object({
  code: z.string().refine((code): code is keyof typeof rejectionStatus => Object.hasOwn(rejectionStatus, code)),
});

type Credentials = ReturnType<typeof readDiagnosticsClients>;
type Transport = (url: string, init: RequestInit) => Promise<Response>;

export type MaintenanceGateway = {
  readCatalog(app: AppId, environment: Environment): Promise<MaintenanceCatalogAnswer>;
  execute(
    target: MaintenanceTarget & { command: MaintenanceCommand },
    requestId: string,
    actorId: string,
  ): Promise<ExecutionAnswer>;
};

/** Fixed receivers and separate service-token scopes. No request to an app comes directly from browser input. */
export function createMaintenanceGateway(
  environment: string,
  credentials: Credentials,
  fetcher: Transport = fetchWithRequestId,
): MaintenanceGateway {
  const targets = new Map<
    string,
    { catalog: ReturnType<typeof createServiceClient>; cleanup: () => ReturnType<typeof createServiceClient> }
  >();
  for (const tier of pollEnvironments(environment)) {
    const credential = credentials[tier];
    if (!credential) continue;
    for (const { id: app } of apps) {
      const client = (scope: string) =>
        createServiceClient(
          {
            ...credential,
            issuer: addressOf("csk-hub", tier) + "/api/auth",
            resource: addressOf(app, tier),
            scope,
          },
          { fetch: fetcher },
        );
      targets.set(`${app}/${tier}`, {
        catalog: client(`api:${app}.diagnostics.read`),
        cleanup: () => client(`api:${app}.maintenance.${storageCleanupCommand}.run`),
      });
    }
  }

  async function readCatalog(app: AppId, environment: Environment): Promise<MaintenanceCatalogAnswer> {
    const target = targets.get(`${app}/${environment}`);
    if (!target) return { state: "unconfigured" };
    try {
      await target.catalog.token();
      const response = await target.catalog.request("/api/ops/maintenance" + (app === "chalmers-sangkor" ? "/" : ""), {
        signal: AbortSignal.timeout(10_000),
      });
      const catalog = catalogSchema.parse(await boundedJson(response));
      if (catalog.runtime.appId !== app || catalog.runtime.environment !== environment)
        throw Error("Unexpected maintenance receiver");
      const commands = catalog.commands.flatMap((command) => {
        const parsed = supported.safeParse(command);
        return parsed.success && parsed.data.environments.includes(environment) ? [parsed.data] : [];
      });
      return { state: "available", catalog: { runtime: catalog.runtime, commands } };
    } catch {
      return { state: "unavailable" };
    }
  }

  async function execute(
    target: MaintenanceTarget & { command: MaintenanceCommand },
    requestId: string,
    actorId: string,
  ): Promise<ExecutionAnswer> {
    const client = targets.get(`${target.app}/${target.environment}`)?.cleanup();
    if (!client || !intentIdPattern.test(requestId) || !actorIdPattern.test(actorId))
      return { state: "not-sent", requestId, reason: "grant-unavailable" };
    try {
      // Establish permission before dispatching; acquisition failure cannot have executed the command.
      await client.token();
    } catch {
      return { state: "not-sent", requestId, reason: "grant-unavailable" };
    }
    try {
      const response = await client.request(
        `/api/ops/maintenance/${storageCleanupCommand}` + (target.app === "chalmers-sangkor" ? "/" : ""),
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ requestId, expectedVersion: target.expectedVersion, actorId }),
          signal: AbortSignal.timeout(70_000),
        },
      );
      if (!response.ok) {
        const parsed = rejection.safeParse(await boundedJson(response, true));
        if (parsed.success && rejectionStatus[parsed.data.code as keyof typeof rejectionStatus] === response.status)
          return { state: "rejected", requestId, reason: parsed.data.code };
        throw Error("Unexpected rejection");
      }
      const report = resultSchema.parse(await boundedJson(response));
      if (
        report.runtime.appId !== target.app ||
        report.runtime.environment !== target.environment ||
        report.runtime.version !== target.expectedVersion ||
        report.requestId !== requestId ||
        (report.values &&
          (Object.keys(report.values).length !== target.command.metricKeys.length ||
            !target.command.metricKeys.every((key) => Object.hasOwn(report.values!, key))))
      )
        throw Error("Unexpected maintenance result");
      return { state: "reported", report };
    } catch {
      // Even a proxy error or invalid response might follow a successful write. Never retry it.
      return { state: "unknown", requestId };
    }
  }

  return { readCatalog, execute };
}
