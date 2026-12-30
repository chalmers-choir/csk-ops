import type { AppId, Environment } from "./targets";

/** What the API answers and the web app shows. The compiler checks both sides. */

export type FeatureCheck = {
  feature: string;
  /** `waiting`: it can't work until chalmerssangkor.se points to the new website. */
  state: "ok" | "failed" | "off" | "waiting";
  reason?: string;
  checkedAt: string;
  /** Original result reuse duration when supplied by the receiving application. */
  reuseMs?: number;
  version?: string;
};

/** The latest central observation or an explicit reason why Loki fallback is in use. */
export type FeatureSourceState = "fresh" | "unavailable" | "stale" | "unconfigured" | "version_mismatch";
export type FeatureSource = { state: FeatureSourceState; checkedAt?: string };
export type FeatureReload = FeatureSource & { reused: boolean };

export type SourceStatus = "stale" | "unavailable";

export type EnvironmentState = "works" | "waiting" | "failing" | "no-reports" | "unknown" | "down";

/** Public DNS/TLS/HTTP evidence; no internal diagnostic connection is used. */
export type PublicHealth =
  | { ok: true; version: string }
  | {
      ok: false;
      status?: number;
      version?: string;
      reason?: "dns" | "tls" | "timeout" | "unreachable" | "http" | "invalid_response";
    };

export type EnvironmentStatus = {
  environment: Environment;
  address: string;
  state: EnvironmentState;
  /** The version observed by a fresh authenticated diagnostic round, or public health. */
  version?: string;
  versionFromDiagnostics?: boolean;
  publicHealth?: PublicHealth;
  /** The most recent log version, not verified by health. */
  versionFromLogs?: boolean;
  /** The version csk-infra says should run. */
  wantedVersion?: string;
  wantedVersionStatus?: SourceStatus;
  featureSource?: FeatureSource;
  featureStatus?: "unavailable" | "previous-version" | "not-yet-reported" | "partial";
  previousFeatures?: FeatureCheck[];
  features: FeatureCheck[];
  /** Errors logged in the last day. Missing when the logs haven't answered. */
  errors?: number;
  errorsStatus?: SourceStatus;
};

export type Release = { version: string; publishedAt: string; url: string };

export type AppStatus = {
  id: AppId;
  name: string;
  latestRelease?: Release;
  latestReleaseStatus?: SourceStatus;
  environments: EnvironmentStatus[];
};

/** A pull request in csk-infra that puts a release in an environment. */
export type Deployment = {
  app: AppId;
  version: string;
  environment: Environment;
  url: string;
  /** `waiting`: a person must merge it. `merged`: no check has answered for it, as when the release bot merges. */
  state: "waiting" | "checking" | "checked" | "check-failed" | "merged";
  /** When it was opened if it waits, otherwise when it was merged. */
  at: string;
};

export type SourceName = "logs" | "github";

export type Overview = {
  checkedAt: string;
  /** Sources that didn't answer. What they tell may be old or missing. */
  failedSources: SourceName[];
  apps: AppStatus[];
  deployments: Deployment[];
  deploymentsStatus?: SourceStatus;
};

export type OperatorTool = { name: string; url: string; description: string; onDemand?: true };
export type Session =
  | { name: string | null; role: "viewer" }
  | { name: string; role: "operator"; tools: OperatorTool[] };
export type SignInProviders = { hub: boolean; github: boolean; local: boolean };

export type Runtime = { version: string; environment?: string };
