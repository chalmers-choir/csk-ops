import type { FeatureCheck } from "@csk-ops/shared/overview";
import type { AppId, Environment } from "@csk-ops/shared/targets";

export const pollIntervalMs = 5 * 60_000;
export const pollFreshnessMs = 11 * 60_000;
export const maxObservationReuseMs = 30 * 60_000;
const clockSkewMs = 60_000;

export function pollEnvironments(environment: string): Environment[] {
  if (environment === "production") return ["production"];
  if (environment === "staging") return ["staging", "development"];
  return [];
}

/** Temporary adapter for receivers and Loki rows without reuse metadata during rollout. */
function legacyReuseMs(app: AppId, feature: string) {
  return (app === "csk-hub" || app === "csk-bookie") && feature === "email" ? maxObservationReuseMs : 0;
}

export function currentObservation(
  app: AppId,
  check: Pick<FeatureCheck, "feature" | "checkedAt" | "reuseMs" | "state">,
  now: number,
) {
  const age = now - Date.parse(check.checkedAt);
  const reuseMs = check.reuseMs ?? legacyReuseMs(app, check.feature);
  if (!Number.isSafeInteger(reuseMs) || reuseMs < 0 || reuseMs > maxObservationReuseMs) return false;
  if (check.state === "off" && check.reuseMs !== undefined && check.reuseMs !== 0) return false;
  const limit = Math.max(pollFreshnessMs, reuseMs + pollIntervalMs);
  return age >= -clockSkewMs && age <= limit;
}

export function domainWait(app: AppId, environment: Environment, feature: string, reason: string | undefined) {
  return (
    environment === "production" &&
    ((app === "csk-bookie" && feature === "website") || (app === "chalmers-sangkor" && feature === "public-address")) &&
    Boolean(reason?.startsWith("http_4"))
  );
}
