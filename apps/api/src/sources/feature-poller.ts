import type { FeatureSourceState } from "@csk-ops/shared/overview";
import { apps, stackOf, type Environment } from "@csk-ops/shared/targets";
import { log } from "../log";
import type { ReadDiagnostics } from "./diagnostics";
import { currentObservation, domainWait, pollEnvironments, pollIntervalMs } from "./feature-policy";
import { readFeatures, type FeatureReports } from "./logs";
import { untilAbort } from "./source";

type Event = "ops.feature-source" | "ops.feature-polled";
type Emit = (event: Event, fields: Record<string, string | number>) => void;

type PollOptions = {
  environment: string;
  diagnostics: ReadDiagnostics;
  legacy: () => Promise<FeatureReports>;
  configured: (environment: Environment) => boolean;
  emit?: Emit;
  now?: () => number;
  targetDeadlineMs?: number;
};

export async function pollFeatures({
  environment,
  diagnostics,
  legacy,
  configured,
  emit = (event, fields) => log.info(event, fields),
  now = Date.now,
  targetDeadlineMs = 75_000,
}: PollOptions) {
  const targets = pollEnvironments(environment);
  if (!targets.length) return;
  // Legacy reports are needed solely to preserve the temporary production domain exception.
  const reports =
    environment === "production"
      ? await untilAbort(legacy(), AbortSignal.timeout(15_000)).catch(() => undefined)
      : undefined;
  await Promise.all(
    targets.flatMap((tier) =>
      apps.map(async ({ id: app }) => {
        let version: string | undefined;
        const source = (state: FeatureSourceState, checkedAt = new Date(now()).toISOString(), featureCount?: number) =>
          emit("ops.feature-source", {
            targetApp: app,
            targetEnvironment: tier,
            ...(version && { targetVersion: version }),
            state,
            checkedAt,
            ...(featureCount !== undefined && { featureCount }),
          });
        if (!configured(tier)) return source("unconfigured");
        try {
          const direct = await untilAbort(
            diagnostics(app, tier, "feature-health"),
            AbortSignal.timeout(targetDeadlineMs),
          );
          if (!("value" in direct)) return source(direct.state);
          // The authorized response itself identifies its serving app, tier and version.
          // Public DNS/TLS/HTTP evidence is separate; it cannot invalidate an authenticated internal round.
          const runtime = direct.value.runtime;
          if (
            runtime.appId !== app ||
            runtime.environment !== tier ||
            !/^[a-zA-Z0-9._+-]{1,128}$/.test(runtime.version)
          )
            return source("unavailable");
          version = runtime.version;
          if (direct.state === "stale") return source("stale");
          const { checks } = direct.value;
          const collected = now();
          if (!checks.length) return source("unavailable");
          if (checks.some((check) => !currentObservation(app, check, collected))) return source("stale");
          const collectedAt = new Date(collected).toISOString();
          for (const { feature, state, reason, checkedAt, reuseMs } of checks) {
            const legacy = reports?.get(stackOf(app, tier))?.get(`${version}\0${feature}`);
            const waiting =
              state === "failed" &&
              (domainWait(app, tier, feature, reason) ||
                (reason === "error" &&
                  legacy?.state === "failed" &&
                  currentObservation(app, legacy, collected) &&
                  domainWait(app, tier, feature, legacy.reason)));
            emit("ops.feature-polled", {
              targetApp: app,
              targetEnvironment: tier,
              targetVersion: version,
              feature,
              state: waiting ? "waiting" : state,
              checkedAt,
              collectedAt,
              ...(reuseMs !== undefined && { reuseMs }),
              ...(reason && { reason: waiting ? "domain_wait" : reason }),
            });
          }
          source("fresh", collectedAt, checks.length);
        } catch {
          source("unavailable");
        }
      }),
    ),
  );
}

/** Start immediately, then every five minutes. One round may run at a time; stop waits for bounded in-flight work. */
export function startFeaturePoller(poll: () => Promise<void>, intervalMs = pollIntervalMs) {
  let pending: Promise<void> | undefined;
  const run = () => {
    if (pending) return;
    pending = Promise.resolve()
      .then(poll)
      .catch(() => log.warn("ops.feature-poll-failed"))
      .finally(() => {
        pending = undefined;
      });
  };
  const timer = setInterval(run, intervalMs);
  run();
  return async () => {
    clearInterval(timer);
    await pending;
  };
}

export function startLiveFeaturePoller(
  environment: string,
  diagnostics: ReadDiagnostics,
  configured: PollOptions["configured"],
  lokiUrl: string,
) {
  return startFeaturePoller(() =>
    pollFeatures({ environment, diagnostics, configured, legacy: () => readFeatures(lokiUrl) }),
  );
}
