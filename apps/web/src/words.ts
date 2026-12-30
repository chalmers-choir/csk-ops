import type {
  AppStatus,
  Deployment,
  EnvironmentState,
  EnvironmentStatus,
  FeatureCheck,
} from "@csk-ops/shared/overview";
import { environmentNames, type Environment } from "@csk-ops/shared/targets";

export const stateNames: Record<EnvironmentState, string> = {
  works: "Works",
  waiting: "Waits for the domain",
  failing: "Something fails",
  "no-reports": "No reports",
  down: "Down",
  unknown: "Feature status unknown",
};

export const featureStateNames: Record<FeatureCheck["state"], string> = {
  ok: "Works",
  failed: "Fails",
  off: "Turned off",
  waiting: "Waits for the domain",
};

export const deploymentStateNames: Record<Deployment["state"], string> = {
  waiting: "Waits for a merge",
  checking: "Being checked",
  checked: "Works",
  "check-failed": "The check failed",
  merged: "Merged",
};

/** `hub-sign-in` becomes "Hub sign in". */
export function featureName(feature: string) {
  const words = feature.replaceAll("-", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Pull requests on dev have versions such as `dev-<commit>-<run>-1`. Seven characters are enough to recognise one. */
export function shortVersion(version: string) {
  return version.replace(/^(dev-[0-9a-f]{7})[0-9a-f]+.*$/, "$1");
}

export function isUpdating({ version, wantedVersion, wantedVersionStatus, versionFromLogs }: EnvironmentStatus) {
  return Boolean(!wantedVersionStatus && !versionFromLogs && version && wantedVersion && version !== wantedVersion);
}

const list = new Intl.ListFormat("en");

/** One sentence about production, since that is what people use. */
export function headline(apps: AppStatus[]) {
  const inState = (...states: EnvironmentState[]) =>
    apps
      .filter(({ environments }) =>
        environments.some(({ environment, state }) => environment === "production" && states.includes(state)),
      )
      .map(({ name }) => name);

  const down = inState("down");
  if (down.length)
    return { good: false, text: `${list.format(down)} ${down.length > 1 ? "are" : "is"} down in production` };
  const problems = inState("failing", "no-reports", "unknown");
  if (problems.length) {
    return {
      good: false,
      text: `${list.format(problems)} ${problems.length > 1 ? "have" : "has"} a problem in production`,
    };
  }
  const waiting = inState("waiting");
  if (waiting.length)
    return {
      good: false,
      text: `${list.format(waiting)} ${waiting.length > 1 ? "are" : "is"} waiting for the domain in production`,
    };
  return { good: true, text: "Everything works in production" };
}

export function publicHealthMessage(status: EnvironmentStatus) {
  const health = status.publicHealth;
  if (!health) return;
  if (health.ok) {
    if (status.versionFromDiagnostics && health.version !== status.version)
      return `Public version ${shortVersion(health.version)} differs from diagnostics`;
    return `Works · ${shortVersion(health.version)}`;
  }
  if (health.reason === "invalid_response") return "Not the expected app health response";
  if (health.status !== undefined) return `HTTP ${health.status}`;
  switch (health.reason) {
    case "dns":
      return "DNS lookup failed";
    case "tls":
      return "TLS verification failed";
    case "timeout":
      return "Request timed out";
    default:
      return "Unreachable";
  }
}

export function featureStatusMessage(status: EnvironmentStatus) {
  switch (status.featureStatus) {
    case "unavailable":
      return "Feature reports unavailable; any results shown are last known.";
    case "previous-version":
      return "No reports for the running version yet; older results are not current.";
    case "partial":
      return "Some features have not reported for the running version yet.";
    case "not-yet-reported":
      return "No features have reported for this version in the last 11 minutes.";
  }
}

export function deploymentName({ version, environment }: Deployment) {
  return `${version} to ${environmentNames[environment].toLowerCase()}`;
}

const relative = new Intl.RelativeTimeFormat("en", { numeric: "auto" });

export function ago(time: string, now = Date.now()) {
  const minutes = Math.round((Date.parse(time) - now) / 60_000);
  if (minutes > -1) return "just now";
  if (minutes > -60) return relative.format(minutes, "minute");
  const hours = Math.round(minutes / 60);
  return hours > -24 ? relative.format(hours, "hour") : relative.format(Math.round(hours / 24), "day");
}

export function featureSourceMessage(source: EnvironmentStatus["featureSource"]) {
  switch (source?.state) {
    case "fresh":
      return "Direct API";
    case "unavailable":
      return "Direct API unavailable";
    case "stale":
      return "Direct API stale";
    case "version_mismatch":
      return "Direct API result is not verified for the running version";
    case "unconfigured":
      return "Direct API not configured";
    default:
      return "No central poll reported";
  }
}

/** Mirror the server's tier boundary; the server still authorizes every diagnostic request. */
export function canReadDiagnostics(ops: string | undefined, target: Environment) {
  if (ops === "production") return target === "production";
  if (ops === "staging") return target === "staging" || target === "development";
  return false;
}

/** A protected command needs a recent, independently verified public serving version.
 * The overview's displayed version may come from the authenticated diagnostic round;
 * that is safe for preparation only when both sources agree. */
export function verifiedMaintenanceVersion(
  status: EnvironmentStatus | undefined,
  checkedAt: string | undefined,
  now = Date.now(),
) {
  // Overview normally refreshes every 30 seconds. Allow one minute of clock skew; do not trust a snapshot older than two rounds.
  const age = now - Date.parse(checkedAt ?? "");
  if (!(age >= -60_000 && age <= 60_000)) return undefined;
  if (!status?.publicHealth?.ok || status.state === "down" || status.versionFromLogs) return undefined;
  if (
    status.featureSource?.state === "stale" ||
    (status.versionFromDiagnostics && status.featureSource?.state !== "fresh")
  )
    return undefined;
  const version = status.publicHealth.version;
  return version && version === status.version ? version : undefined;
}
