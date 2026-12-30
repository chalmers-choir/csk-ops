import { createServiceClient } from "@chalmers-choir/api";
import { fetchWithRequestId } from "@chalmers-choir/logging";
import type { ApplicationRuntime } from "@chalmers-choir/runtime";
import type { DiagnosticAnswer, DiagnosticKind, DiagnosticValues } from "@csk-ops/shared/diagnostics";
import { addressOf, apps, environments, isAppId, type AppId, type Environment } from "@csk-ops/shared/targets";
import * as z from "zod";
import { log } from "../log";
import { maxObservationReuseMs } from "./feature-policy";
import { untilAbort } from "./source";

const credential = z.strictObject({
  clientId: z
    .string()
    .min(1)
    .max(512)
    .refine((value) => value.trim() === value),
  clientSecret: z
    .string()
    .min(1)
    .max(4096)
    .refine((value) => value.trim() === value),
});
type Credentials = Partial<Record<Environment, z.infer<typeof credential>>>;

export function readDiagnosticsClients(runtime: ApplicationRuntime, raw: string | undefined): Credentials {
  if (!raw) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw Error("Invalid DIAGNOSTICS_CLIENTS");
  }
  const values = z.partialRecord(z.enum(environments), credential).safeParse(parsed);
  if (!values.success) throw Error("Invalid DIAGNOSTICS_CLIENTS");
  if (runtime.mode !== "deployed" && Object.keys(values.data).length)
    throw Error("DIAGNOSTICS_CLIENTS is only for deployed Ops");
  if (runtime.environment !== "production" && values.data.production)
    throw Error("Production DIAGNOSTICS_CLIENTS requires production Ops");
  if (runtime.environment === "production" && (values.data.staging || values.data.development))
    throw Error("Production Ops DIAGNOSTICS_CLIENTS may only target production");
  if (
    runtime.mode === "deployed" &&
    runtime.environment !== "production" &&
    runtime.environment !== "staging" &&
    Object.keys(values.data).length
  )
    throw Error("DIAGNOSTICS_CLIENTS requires staging or production Ops");
  const entries = Object.values(values.data);
  if (
    new Set(entries.map((entry) => entry.clientId)).size !== entries.length ||
    new Set(entries.map((entry) => entry.clientSecret)).size !== entries.length
  )
    throw Error("DIAGNOSTICS_CLIENTS must use distinct credentials per environment");
  return values.data;
}

export const appIdSchema = z.custom<AppId>((value) => typeof value === "string" && isAppId(value));
export const environmentSchema = z.enum(environments);
export const versionSchema = z.string().regex(/^[a-zA-Z0-9._+-]{1,128}$/);
export const runtimeSchema = z.object({
  appId: appIdSchema,
  environment: environmentSchema,
  version: versionSchema,
});
export const timestamp = z.iso.datetime();
export const checkName = z.string().regex(/^[a-z][a-z0-9-]{0,63}$/);
const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const reuseMs = z.number().int().nonnegative().max(maxObservationReuseMs).optional();
const check = z.discriminatedUnion("state", [
  z.object({ feature: checkName, state: z.literal("off"), checkedAt: timestamp, reuseMs: z.literal(0).optional() }),
  z.object({ feature: checkName, state: z.literal("ok"), checkedAt: timestamp, durationMs: count, reuseMs }),
  z.object({
    feature: checkName,
    state: z.literal("failed"),
    checkedAt: timestamp,
    durationMs: count,
    reason: z.enum(["timeout", "error", "http_4xx"]),
    reuseMs,
  }),
]);
const descriptor = z
  .object({
    id: z.enum(["storage", "storage-inventory"]),
    environments: z.array(z.enum(environments)).max(3),
    effect: z.literal("read"),
    parameters: z.tuple([]),
  })
  .transform(({ id, environments }) => ({ id, environments }));
function result<T extends z.ZodType>(values: T) {
  return z.discriminatedUnion("state", [
    z.object({ state: z.enum(["ok", "partial"]), checkedAt: timestamp, values }),
    z.object({ state: z.literal("unavailable"), checkedAt: timestamp }),
  ]);
}
const schemas = {
  "feature-health": z.object({
    runtime: runtimeSchema,
    checks: z
      .array(check)
      .max(64)
      .refine((items) => new Set(items.map((item) => item.feature)).size === items.length),
  }),
  catalog: z.object({
    runtime: runtimeSchema,
    diagnostics: z
      .array(descriptor)
      .max(2)
      .refine((items) => new Set(items.map((item) => item.id)).size === items.length),
  }),
  storage: z.object({
    runtime: runtimeSchema,
    result: result(
      z.object({
        cutoffMs: count,
        liveCount: count,
        nonLiveCount: count,
        awaitingEligibilityCount: count,
        eligibleCount: count,
        retryDeferredCount: count,
      }),
    ),
  }),
  "storage-inventory": z.object({
    runtime: runtimeSchema,
    result: result(
      z.object({
        inventoryComplete: z.boolean(),
        totalCount: count.nullable(),
        totalBytes: count.nullable(),
        observedCount: count,
        observedBytes: count,
        observedLiveCount: count,
        observedLiveBytes: count,
        observedNonLiveCount: count,
        observedNonLiveBytes: count,
        observedUnmatchedCount: count,
        observedUnmatchedBytes: count,
        observedUnmanagedCount: count,
        observedUnmanagedBytes: count,
      }),
    ).refine(
      (value) =>
        value.state === "unavailable" ||
        (value.state === "partial"
          ? !value.values.inventoryComplete && value.values.totalCount === null && value.values.totalBytes === null
          : value.values.inventoryComplete && value.values.totalCount !== null && value.values.totalBytes !== null),
    ),
  }),
} satisfies { [K in DiagnosticKind]: z.ZodType<DiagnosticValues[K]> };

const paths = {
  "feature-health": "/api/ops/feature-health",
  catalog: "/api/ops/diagnostics",
  storage: "/api/ops/diagnostics/storage",
  "storage-inventory": "/api/ops/diagnostics/storage-inventory",
} as const;

const seconds = { "feature-health": 30, catalog: 300, storage: 30, "storage-inventory": 60 } as const;

export async function boundedJson(response: Response, allowError = false, signal = AbortSignal.timeout(35_000)) {
  if ((!allowError && !response.ok) || !response.body) throw Error("Source unavailable");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let size = 0,
    body = "";
  try {
    while (true) {
      const { value, done } = await untilAbort(reader.read(), signal);
      if (done) break;
      size += value.byteLength;
      if (size > 64 * 1024) throw Error("Response too large");
      body += decoder.decode(value, { stream: true });
    }
    return JSON.parse(body + decoder.decode());
  } finally {
    // Cleanup must never hold the next polling round hostage.
    void reader.cancel().catch(() => {});
  }
}

export type ReadDiagnostics = <K extends DiagnosticKind>(
  app: AppId,
  environment: Environment,
  kind: K,
) => Promise<DiagnosticAnswer<K>>;

function reader<K extends DiagnosticKind>(
  app: AppId,
  environment: Environment,
  kind: K,
  load: (signal: AbortSignal) => Promise<DiagnosticValues[K]>,
  now: () => number,
  deadlineMs: number,
) {
  let previous: { value: DiagnosticValues[K]; fetchedAt: string } | undefined;
  let cached: DiagnosticAnswer<K> | undefined;
  let completedAt = 0;
  let pending: Promise<DiagnosticAnswer<K>> | undefined;
  let revision = 0;
  let unfinished: Promise<DiagnosticValues[K]> | undefined;
  const read = async (): Promise<DiagnosticAnswer<K>> => {
    if (pending) return pending;
    if (cached && now() - completedAt < seconds[kind] * 1000) return cached;
    // A timed-out transport which ignored abort must not start another identical probe every round.
    if (unfinished) return previous ? { state: "stale", ...previous } : { state: "unavailable" };
    const startedRevision = revision;
    const signal = AbortSignal.timeout(deadlineMs);
    const request = load(signal);
    const work = untilAbort(request, signal)
      .then(
        (value): DiagnosticAnswer<K> => {
          const fresh = { value, fetchedAt: new Date(now()).toISOString() };
          if (startedRevision === revision) previous = fresh;
          return { state: "fresh", ...fresh };
        },
        (): DiagnosticAnswer<K> => {
          if (signal.aborted) {
            unfinished = request;
            const clear = () => {
              if (unfinished === request) unfinished = undefined;
            };
            void request.then(clear, clear);
          }
          log.warn("diagnostics.source_failed", { targetApp: app, targetEnvironment: environment, diagnostic: kind });
          return startedRevision === revision && previous ? { state: "stale", ...previous } : { state: "unavailable" };
        },
      )
      .then((answer) => {
        if (startedRevision === revision) {
          cached = answer;
          completedAt = now();
        }
        return answer;
      })
      .finally(() => {
        if (pending === work) pending = undefined;
      });
    return (pending = work);
  };
  return Object.assign(read, {
    invalidate() {
      // An earlier request must not cache a pre-operation snapshot after invalidation.
      revision++;
      pending = cached = previous = undefined;
    },
  });
}

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/** All authenticated receivers use the same canonical origin and redirect-safe service client. */
export function serviceClientFor(
  app: AppId,
  environment: Environment,
  config: NonNullable<Credentials[Environment]>,
  scope: string,
  fetcher: Fetch,
) {
  return createServiceClient(
    {
      ...config,
      issuer: addressOf("csk-hub", environment) + "/api/auth",
      resource: addressOf(app, environment),
      scope: `api:${app}.${scope}`,
    },
    { fetch: fetcher },
  );
}

export function receiverPath(app: AppId, path: string) {
  // Next.js website uses trailingSlash: true; never follow redirects with a service token.
  return path + (app === "chalmers-sangkor" ? "/" : "");
}

export function createDiagnostics(
  credentials: Credentials,
  fetcher: Fetch = fetchWithRequestId,
  now = Date.now,
  deadlineMs = 65_000,
) {
  const targets = new Map<string, { [K in DiagnosticKind]: ReturnType<typeof reader<K>> }>();
  for (const environment of environments) {
    const config = credentials[environment];
    if (!config) continue;
    for (const { id: app } of apps) {
      const client = serviceClientFor(app, environment, config, "diagnostics.read", fetcher);
      function forKind<K extends DiagnosticKind>(kind: K) {
        return reader(
          app,
          environment,
          kind,
          async (deadline) => {
            // A cold feature check can include Bookie's bounded SMTP probe. Acquiring the token separately
            // keeps its discovery/request timeout from consuming the feature check's time budget.
            await client.token();
            deadline.throwIfAborted();
            const timeoutMs = kind === "feature-health" ? 35_000 : 10_000;
            const path = receiverPath(app, paths[kind]);
            const signal = AbortSignal.any([deadline, AbortSignal.timeout(timeoutMs)]);
            const response = await client.request(path, { method: "GET", signal });
            const data = schemas[kind].parse(await boundedJson(response, false, signal)) as DiagnosticValues[K];
            if (data.runtime.appId !== app || data.runtime.environment !== environment)
              throw Error("Unexpected diagnostic runtime");
            return data;
          },
          now,
          deadlineMs,
        );
      }
      targets.set(`${app}/${environment}`, {
        "feature-health": forKind("feature-health"),
        catalog: forKind("catalog"),
        storage: forKind("storage"),
        "storage-inventory": forKind("storage-inventory"),
      });
    }
  }
  const read: ReadDiagnostics = async (app, environment, kind) => {
    const target = targets.get(`${app}/${environment}`);
    return target ? await target[kind]() : { state: "unconfigured" };
  };
  return Object.assign(read, {
    invalidateTarget(app: AppId, environment: Environment) {
      for (const reader of Object.values(targets.get(`${app}/${environment}`) ?? {})) reader.invalidate();
    },
  });
}
