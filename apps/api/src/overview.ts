import type {
  Deployment,
  EnvironmentState,
  EnvironmentStatus,
  FeatureCheck,
  Overview,
  Release,
} from "@csk-ops/shared/overview";
import { addressOf, apps, environments, stackOf, type AppId, type Environment } from "@csk-ops/shared/targets";
import { readDeployments, readReleases, readWantedVersions } from "./sources/github";
import { readHealth, type Health } from "./sources/health";
import { readErrors, readFeatures, type FeatureReport } from "./sources/logs";
import { createSource, type Answer } from "./sources/source";

/**
 * Until chalmerssangkor.se points to the new website, the old one answers there with an error (4xx), and these two
 * checks can't pass. The alerts in Grafana have the same exception. Remove both when the domain has moved, or they
 * hide the same error later.
 */
const waitForDomain = ["chalmers-sangkor/public-address", "csk-bookie/website"];

function toCheck(app: AppId, environment: Environment, report: FeatureReport): FeatureCheck {
  const { feature, state, reason, checkedAt } = report;
  const waits =
    environment === "production" &&
    state === "failed" &&
    Boolean(reason?.startsWith("http_4")) &&
    waitForDomain.includes(`${app}/${feature}`);
  return { feature, state: waits ? "waiting" : state, checkedAt, ...(reason && { reason }) };
}

function stateOf(health: Health, features: FeatureCheck[], logsAnswer: boolean): EnvironmentState {
  const waits = features.some(({ state }) => state === "waiting");
  if (!health.ok) {
    const oldSite = health.status !== undefined && health.status >= 400 && health.status < 500;
    const publicAddressWaits = features.some(
      ({ feature, state }) => feature === "public-address" && state === "waiting",
    );
    if (!(oldSite && publicAddressWaits)) return "down";
  }
  if (features.some(({ state }) => state === "failed")) return "failing";
  if (waits) return "waiting";
  return features.length === 0 && logsAnswer ? "no-reports" : "works";
}

export function environmentStatus(
  app: AppId,
  environment: Environment,
  health: Health,
  features: Answer<Map<string, Map<string, FeatureReport>>>,
  wantedVersion: string | undefined,
): EnvironmentStatus {
  const reports = [...(features.value?.get(stackOf(app, environment))?.values() ?? [])].sort((a, b) =>
    a.feature.localeCompare(b.feature),
  );
  const checks = reports.map((report) => toCheck(app, environment, report));
  // The logs tell the version when the address can't.
  const version = health.version ?? reports.toSorted((a, b) => b.checkedAt.localeCompare(a.checkedAt))[0]?.version;
  return {
    environment,
    address: addressOf(app, environment),
    state: stateOf(health, checks, !features.failed),
    ...(version && { version }),
    ...(wantedVersion && { wantedVersion }),
    features: checks,
  };
}

export type ReadOverview = () => Promise<Overview>;

/** Puts together what the apps, the logs and GitHub say. */
export function createOverview(lokiUrl: string): ReadOverview {
  const healths = createSource("health", 15, async () => {
    const entries = await Promise.all(
      apps.flatMap(({ id }) =>
        environments.map(async (environment) => [stackOf(id, environment), await readHealth(id, environment)] as const),
      ),
    );
    return { checkedAt: new Date().toISOString(), byStack: new Map(entries) };
  });
  const features = createSource("logs", 30, () => readFeatures(lokiUrl));
  const errors = createSource("logs", 60, () => readErrors(lokiUrl));
  const wanted = createSource("github", 60, readWantedVersions);
  const deployments = createSource<Deployment[]>("github", 5 * 60, readDeployments);
  const releases = createSource<Map<AppId, Release>>("github", 20 * 60, readReleases);

  return async () => {
    const [health, checks, errorCounts, pins, deployed, released] = await Promise.all([
      healths(),
      features(),
      errors(),
      wanted(),
      deployments(),
      releases(),
    ]);
    return {
      checkedAt: health.value!.checkedAt,
      failedSources: [
        ...(checks.failed || errorCounts.failed ? (["logs"] as const) : []),
        ...(pins.failed || deployed.failed || released.failed ? (["github"] as const) : []),
      ],
      apps: apps.map(({ id, name }) => ({
        id,
        name,
        latestRelease: released.value?.get(id),
        environments: environments.map((environment) => ({
          ...environmentStatus(
            id,
            environment,
            health.value!.byStack.get(stackOf(id, environment))!,
            checks,
            pins.value?.get(`${id}/${environment}`),
          ),
          errors: errorCounts.value && (errorCounts.value.get(stackOf(id, environment)) ?? 0),
        })),
      })),
      deployments: deployed.value ?? [],
    };
  };
}
