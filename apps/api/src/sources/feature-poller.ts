import type { FeatureCheck, FeatureReload, FeatureSourceState } from "@csk-ops/shared/overview";
import { apps, stackOf, type AppId, type Environment } from "@csk-ops/shared/targets";
import { log } from "../log";
import type { ReadDiagnostics } from "./diagnostics";
import { currentObservation, domainWait, pollEnvironments, pollIntervalMs } from "./feature-policy";
import { readFeatures, type FeatureReports, type PolledReport } from "./logs";
import { createSource, untilAbort } from "./source";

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

const reloadCooldownMs = 30_000;
// The overview reads Loki every 30 seconds. Bridge its cache and ingestion delay only.
const recentResultMs = 60_000;
type CompletedReport = PolledReport & { checkedAt: string };
type Trigger = "scheduled" | "manual";

export function createFeaturePoller({
  environment,
  diagnostics,
  legacy,
  configured,
  emit = (event, fields) => log.info(event, fields),
  now = Date.now,
  targetDeadlineMs = 75_000,
}: PollOptions) {
  const tiers = pollEnvironments(environment);
  const pending = new Map<string, Promise<CompletedReport>>();
  const latest = new Map<string, CompletedReport>();
  // Legacy reports are needed solely to preserve the temporary production domain exception.
  const legacyReports = createSource("logs", 30, () => untilAbort(legacy(), AbortSignal.timeout(15_000)), now);

  async function collect(app: AppId, tier: Environment, trigger: Trigger): Promise<CompletedReport> {
    let version: string | undefined;
    const source = (
      state: FeatureSourceState,
      checkedAt = new Date(now()).toISOString(),
      checks: FeatureCheck[] = [],
    ) => {
      emit("ops.feature-source", {
        targetApp: app,
        targetEnvironment: tier,
        ...(version && { targetVersion: version }),
        state,
        checkedAt,
        trigger,
        ...(checks.length > 0 && { featureCount: checks.length }),
      });
      return { state, checkedAt, version, checks };
    };
    if (!configured(tier)) return source("unconfigured");
    try {
      const [direct, legacyAnswer] = await Promise.all([
        untilAbort(diagnostics(app, tier, "feature-health"), AbortSignal.timeout(targetDeadlineMs)),
        tier === "production" && (app === "csk-bookie" || app === "chalmers-sangkor") ? legacyReports() : undefined,
      ]);
      const reports = !legacyAnswer?.failed ? legacyAnswer?.value : undefined;
      if (!("value" in direct)) return source(direct.state);
      // The authenticated response identifies the app, tier and version independently of public health.
      const runtime = direct.value.runtime;
      if (runtime.appId !== app || runtime.environment !== tier || !/^[a-zA-Z0-9._+-]{1,128}$/.test(runtime.version))
        return source("unavailable");
      version = runtime.version;
      if (direct.state === "stale") return source("stale");
      const { checks } = direct.value;
      const collected = now();
      if (!checks.length) return source("unavailable");
      if (checks.some((check) => !currentObservation(app, check, collected))) return source("stale");
      const collectedAt = new Date(collected).toISOString();
      const observations: FeatureCheck[] = [];
      for (const { feature, state, reason, checkedAt, reuseMs } of checks) {
        const legacy = reports?.get(stackOf(app, tier))?.get(`${version}\0${feature}`);
        const waiting =
          state === "failed" &&
          (domainWait(app, tier, feature, reason) ||
            (reason === "error" &&
              legacy?.state === "failed" &&
              currentObservation(app, legacy, collected) &&
              domainWait(app, tier, feature, legacy.reason)));
        const observation: FeatureCheck = {
          feature,
          state: waiting ? "waiting" : state,
          checkedAt,
          version,
          ...(reuseMs !== undefined && { reuseMs }),
          ...(reason && { reason: waiting ? "domain_wait" : reason }),
        };
        observations.push(observation);
        emit("ops.feature-polled", {
          targetApp: app,
          targetEnvironment: tier,
          targetVersion: version,
          feature,
          state: observation.state,
          checkedAt,
          ...(reuseMs !== undefined && { reuseMs }),
          ...(observation.reason && { reason: observation.reason }),
          collectedAt,
          trigger,
        });
      }
      return source("fresh", collectedAt, observations);
    } catch {
      return source("unavailable");
    }
  }

  function collectTarget(app: AppId, tier: Environment, trigger: Trigger) {
    const key = stackOf(app, tier);
    const active = pending.get(key);
    if (active) return { report: active, reused: true };
    const previous = latest.get(key);
    if (previous && now() - Date.parse(previous.checkedAt) < reloadCooldownMs)
      return { report: Promise.resolve(previous), reused: true };
    const report = collect(app, tier, trigger)
      .then((result) => {
        latest.set(key, result);
        return result;
      })
      .finally(() => pending.delete(key));
    pending.set(key, report);
    return { report, reused: false };
  }

  function current(app: AppId, report: CompletedReport): CompletedReport {
    return report.state === "fresh" && report.checks.some((check) => !currentObservation(app, check, now()))
      ? { ...report, state: "stale", checks: [] }
      : report;
  }

  return {
    async pollAll() {
      await Promise.all(tiers.flatMap((tier) => apps.map(({ id }) => collectTarget(id, tier, "scheduled").report)));
    },
    async reload(app: AppId, tier: Environment): Promise<FeatureReload> {
      if (!tiers.includes(tier) || !configured(tier)) return { state: "unconfigured", reused: false };
      const { report, reused } = collectTarget(app, tier, "manual");
      const { state, checkedAt } = current(app, await report);
      return { state, checkedAt, reused };
    },
    recent(app: AppId, tier: Environment): CompletedReport | undefined {
      const result = latest.get(stackOf(app, tier));
      if (!result || now() - Date.parse(result.checkedAt) >= recentResultMs) return undefined;
      return current(app, result);
    },
    async waitForPending() {
      await Promise.all(pending.values());
    },
  };
}

export type FeaturePoller = ReturnType<typeof createFeaturePoller>;

export function pollFeatures(options: PollOptions) {
  return createFeaturePoller(options).pollAll();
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
  const poller = createFeaturePoller({ environment, diagnostics, configured, legacy: () => readFeatures(lokiUrl) });
  const stop = startFeaturePoller(poller.pollAll);
  return {
    ...poller,
    async stop() {
      await stop();
      await poller.waitForPending();
    },
  };
}
