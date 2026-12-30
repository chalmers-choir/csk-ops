import type { EnvironmentStatus, FeatureCheck, Overview } from "@csk-ops/shared/overview";
import { addressOf, apps, environments, type AppId } from "@csk-ops/shared/targets";

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

const versions: Record<AppId, string> = {
  "csk-hub": "1.4.0",
  "csk-bookie": "1.2.1",
  "chalmers-sangkor": "1.0.3",
  klokkylen: "1.1.0",
  utantill: "0.9.2",
};

const featureNames: Record<AppId, string[]> = {
  "csk-hub": ["database", "email", "live-updates", "public-address", "push"],
  "csk-bookie": ["database", "email", "hub-sign-in", "payments", "public-address", "website"],
  "chalmers-sangkor": ["bookie", "database", "hub-sign-in", "public-address", "storage"],
  klokkylen: ["database", "hub-sign-in", "public-address", "storage"],
  utantill: ["database", "hub-sign-in", "public-address", "storage"],
};

const deployment = (app: AppId, version: string, environment: "production" | "staging") => ({
  app,
  version,
  environment,
  url: `https://github.com/chalmers-choir/csk-infra/pulls?q=${app}+${version}+${environment}`,
});

/** Made-up data that shows every state, for development without access to the logs. */
export function sampleOverview(): Overview {
  const status = (id: AppId, environment: (typeof environments)[number]): EnvironmentStatus => ({
    environment,
    address: addressOf(id, environment),
    state: "works",
    version: versions[id],
    publicHealth: { ok: true, version: versions[id] },
    wantedVersion: versions[id],
    errors: 0,
    features: featureNames[id].map((feature): FeatureCheck => ({
      feature,
      state: environment !== "production" && ["email", "payments"].includes(feature) ? "off" : "ok",
      checkedAt: minutesAgo(3),
    })),
  });

  const overview: Overview = {
    checkedAt: new Date().toISOString(),
    failedSources: [],
    apps: apps.map(({ id, name }) => ({
      id,
      name,
      latestRelease: {
        version: versions[id],
        publishedAt: minutesAgo(3000),
        url: `https://github.com/chalmers-choir/${id}/releases`,
      },
      environments: environments.map((environment) => status(id, environment)),
    })),
    deployments: [
      { ...deployment("csk-hub", "1.5.0", "production"), state: "waiting", at: minutesAgo(18) },
      { ...deployment("klokkylen", "1.2.0", "staging"), state: "checking", at: minutesAgo(2) },
      { ...deployment("csk-hub", "1.5.0", "staging"), state: "checked", at: minutesAgo(25) },
      { ...deployment("csk-bookie", "1.2.1", "production"), state: "check-failed", at: minutesAgo(1500) },
      { ...deployment("utantill", "0.9.2", "production"), state: "merged", at: minutesAgo(3000) },
    ],
  };

  const edit = (id: AppId, environment: (typeof environments)[number], change: Partial<EnvironmentStatus>) =>
    Object.assign(
      overview.apps.find((app) => app.id === id)!.environments.find((other) => other.environment === environment)!,
      change,
    );
  const failing = (id: AppId, name: string, state: "failed" | "waiting", reason: string) =>
    status(id, "production").features.map((check) => (check.feature === name ? { ...check, state, reason } : check));

  overview.apps[0]!.latestRelease!.version = "1.5.0";
  edit("csk-hub", "staging", {
    version: "1.5.0",
    wantedVersion: "1.5.0",
    publicHealth: { ok: true, version: "1.5.0" },
  });
  edit("klokkylen", "staging", { wantedVersion: "1.2.0", featureSource: { state: "fresh", checkedAt: minutesAgo(1) } });
  edit("csk-bookie", "production", {
    state: "failing",
    errors: 14,
    features: failing("csk-bookie", "email", "failed", "ETIMEDOUT"),
  });
  edit("chalmers-sangkor", "production", {
    state: "waiting",
    publicHealth: { ok: false, status: 404, reason: "http" },
    features: failing("chalmers-sangkor", "public-address", "waiting", "http_404"),
  });
  edit("utantill", "staging", {
    state: "down",
    version: undefined,
    publicHealth: { ok: false, reason: "unreachable" },
    features: [],
  });
  edit("utantill", "development", {
    state: "no-reports",
    featureStatus: "previous-version",
    features: [],
    previousFeatures: status("utantill", "development").features.map((check) => ({ ...check, version: "0.9.1" })),
  });
  edit("klokkylen", "development", {
    state: "unknown",
    featureStatus: "unavailable",
    featureSource: { state: "unavailable", checkedAt: minutesAgo(1) },
    wantedVersionStatus: "stale",
    errorsStatus: "unavailable",
    errors: undefined,
  });
  overview.apps.find(({ id }) => id === "klokkylen")!.latestReleaseStatus = "stale";
  return overview;
}
