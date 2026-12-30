import type {
  EnvironmentState,
  EnvironmentStatus,
  FeatureCheck,
  Overview,
  SourceStatus,
} from "@csk-ops/shared/overview";
import { addressOf, apps, environments, stackOf, type AppId, type Environment } from "@csk-ops/shared/targets";
import { domainWait } from "./sources/feature-policy";
import type { FeaturePoller } from "./sources/feature-poller";
import { createGitHubSources } from "./sources/github";
import { readHealth, type Health } from "./sources/health";
import { readErrors, readFeatures, readPolledFeatures, type FeatureReport, type PolledReport } from "./sources/logs";
import { createSource, type Answer } from "./sources/source";

/** Legacy domain-wait evidence must match the exact app, environment and HTTP 4xx failure. */
function toCheck(app: AppId, environment: Environment, report: FeatureReport): FeatureCheck {
  const { feature, state, reason, checkedAt } = report;
  const waits = state === "failed" && domainWait(app, environment, feature, reason);
  return { feature, state: waits ? "waiting" : state, checkedAt, version: report.version, ...(reason && { reason }) };
}

function stateOf(
  health: Health,
  features: FeatureCheck[],
  featureStatus: EnvironmentStatus["featureStatus"],
  publicVersionMismatch: boolean,
): EnvironmentState {
  const waits = features.some(({ state }) => state === "waiting");
  if (!health.ok) {
    const oldSite = health.status !== undefined && health.status >= 400 && health.status < 500;
    const publicAddressWaits = features.some(
      ({ feature, state }) => feature === "public-address" && state === "waiting",
    );
    if (!(oldSite && publicAddressWaits && featureStatus !== "unavailable")) return "down";
  }
  if (publicVersionMismatch) return "failing";
  if (featureStatus === "unavailable") return "unknown";
  if (features.some(({ state }) => state === "failed")) return "failing";
  if (waits) return "waiting";
  return featureStatus ? "no-reports" : "works";
}

function sourceStatus<T>(answer: Answer<T> | undefined): SourceStatus | undefined {
  return answer?.failed ? (answer.value === undefined ? "unavailable" : "stale") : undefined;
}

export function environmentStatus(
  app: AppId,
  environment: Environment,
  health: Health,
  features: Answer<Map<string, Map<string, FeatureReport>>>,
  wantedVersion: string | undefined,
  polled?: Answer<Map<string, PolledReport>>,
  recent?: PolledReport,
): EnvironmentStatus {
  const logged = polled?.value?.get(stackOf(app, environment));
  const local = recent?.checkedAt && (!logged?.checkedAt || recent.checkedAt >= logged.checkedAt) ? recent : undefined;
  const direct = local ?? logged;
  const source =
    !local && polled?.failed
      ? {
          state: direct ? ("stale" as const) : ("unavailable" as const),
          ...(direct && { checkedAt: direct.checkedAt }),
        }
      : direct && { state: direct.state, checkedAt: direct.checkedAt };
  const reports = [...(features.value?.get(stackOf(app, environment))?.values() ?? [])].sort((a, b) =>
    b.checkedAt.localeCompare(a.checkedAt),
  );
  const authoritative = source?.state === "fresh" && direct?.version ? direct : undefined;
  // A fresh authenticated round is version evidence even while the public address is broken.
  // When public and diagnostic versions disagree, show both rather than pretending either is current everywhere.
  const version = authoritative?.version ?? health.version ?? reports[0]?.version;
  const publicVersionMismatch = Boolean(health.ok && authoritative && health.version !== authoritative.version);
  const current = reports.filter((report) => report.version === version);
  const currentNames = new Set(current.map(({ feature }) => feature));
  const previous = new Map<string, FeatureReport>();
  for (const report of reports) {
    if (report.version !== version && !currentNames.has(report.feature) && !previous.has(report.feature))
      previous.set(report.feature, report);
  }
  const sortedChecks = (items: FeatureReport[]) =>
    items.sort((a, b) => a.feature.localeCompare(b.feature)).map((report) => toCheck(app, environment, report));
  const checks = authoritative
    ? [...authoritative.checks].sort((a, b) => a.feature.localeCompare(b.feature))
    : sortedChecks(current);
  const previousFeatures = authoritative ? [] : sortedChecks([...previous.values()]);
  const featureStatus = authoritative
    ? undefined
    : features.failed
      ? "unavailable"
      : checks.length === 0
        ? previousFeatures.length
          ? "previous-version"
          : "not-yet-reported"
        : previousFeatures.length
          ? "partial"
          : undefined;
  return {
    environment,
    address: addressOf(app, environment),
    state: stateOf(health, checks, featureStatus, publicVersionMismatch),
    publicHealth: health,
    ...(version && { version }),
    ...(authoritative && { versionFromDiagnostics: true }),
    ...(!authoritative && !health.version && version && { versionFromLogs: true }),
    ...(wantedVersion && { wantedVersion }),
    ...(featureStatus && { featureStatus }),
    ...(source && { featureSource: source }),
    ...(previousFeatures.length > 0 && { previousFeatures }),
    features: checks,
  };
}

export type ReadOverview = () => Promise<Overview>;

/** Puts together what the apps, the logs and GitHub say. */
export function createOverview(lokiUrl: string, recent?: FeaturePoller["recent"]): ReadOverview {
  const healths = createSource("health", 15, async () => {
    const entries = await Promise.all(
      apps.flatMap(({ id }) =>
        environments.map(async (environment) => [stackOf(id, environment), await readHealth(id, environment)] as const),
      ),
    );
    return { checkedAt: new Date().toISOString(), byStack: new Map(entries) };
  });
  const features = createSource("logs", 30, () => readFeatures(lokiUrl));
  const polled = createSource("logs", 30, () => readPolledFeatures(lokiUrl));
  const errors = createSource("logs", 60, () => readErrors(lokiUrl));
  const github = createGitHubSources();

  return async () => {
    const [health, checks, direct, errorCounts, pins, deployed, released] = await Promise.all([
      healths(),
      features(),
      polled(),
      errors(),
      github.wanted(),
      github.deployments(),
      github.releases(),
    ]);
    return {
      checkedAt: health.value!.checkedAt,
      failedSources: [
        ...(checks.failed || direct.failed || errorCounts.failed ? (["logs"] as const) : []),
        ...([...pins.values(), ...released.values()].some(({ failed }) => failed) || deployed.failed
          ? (["github"] as const)
          : []),
      ],
      apps: apps.map(({ id, name }) => ({
        id,
        name,
        latestRelease: released.get(id)?.value,
        latestReleaseStatus: sourceStatus(released.get(id)),
        environments: environments.map((environment) => ({
          ...environmentStatus(
            id,
            environment,
            health.value!.byStack.get(stackOf(id, environment))!,
            checks,
            pins.get(`${id}/${environment}`)?.value,
            direct,
            recent?.(id, environment),
          ),
          wantedVersionStatus: sourceStatus(pins.get(`${id}/${environment}`)),
          errors: errorCounts.value && (errorCounts.value.get(stackOf(id, environment)) ?? 0),
          errorsStatus: sourceStatus(errorCounts),
        })),
      })),
      deployments: deployed.value ?? [],
      deploymentsStatus: sourceStatus(deployed),
    };
  };
}
