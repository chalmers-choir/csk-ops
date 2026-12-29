import type { DiagnosticAnswer } from "@csk-ops/shared/diagnostics";
import type { EnvironmentStatus, FeatureCheck } from "@csk-ops/shared/overview";
import type { AppId } from "@csk-ops/shared/targets";

/** Only a fresh direct answer for the version independently reported by public health may replace the log list. */
export function directFeatureChecks(
  app: AppId,
  status: EnvironmentStatus,
  answer: DiagnosticAnswer<"feature-health"> | undefined,
  stale: boolean,
  failed: boolean,
): FeatureCheck[] | undefined {
  if (
    stale ||
    failed ||
    answer?.state !== "fresh" ||
    status.versionFromLogs ||
    !status.version ||
    answer.value.runtime.appId !== app ||
    answer.value.runtime.version !== status.version ||
    answer.value.runtime.environment !== status.environment
  )
    return undefined;
  // Domain waits remain a Loki/Grafana policy while both sources coexist. A generic direct error alone
  // cannot prove an HTTP 4xx. Require a matching current-version log report; never turn a timeout into a wait.
  const canWait = (feature: string) =>
    status.environment === "production" &&
    status.featureStatus !== "unavailable" &&
    ((app === "csk-bookie" && feature === "website") || (app === "chalmers-sangkor" && feature === "public-address")) &&
    status.features.some(
      (check) => check.feature === feature && check.state === "waiting" && check.version === status.version,
    );
  return answer.value.checks.map(({ feature, state, checkedAt, reason }) => ({
    feature,
    state: state === "failed" && reason === "error" && canWait(feature) ? "waiting" : state,
    checkedAt,
    version: answer.value.runtime.version,
    ...(reason && { reason }),
  }));
}

export function directEnvironmentState(status: EnvironmentStatus, checks: FeatureCheck[]) {
  if (status.state === "down") return "down";
  if (checks.some(({ state }) => state === "failed")) return "failing";
  if (checks.some(({ state }) => state === "waiting")) return "waiting";
  return checks.length ? "works" : "no-reports";
}
