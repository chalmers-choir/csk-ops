import type { ObservedCheck } from "@csk-ops/shared/diagnostics";
import type { AppId, Environment } from "@csk-ops/shared/targets";

export const pollIntervalMs = 5 * 60_000;
export const pollFreshnessMs = 11 * 60_000;
const clockSkewMs = 60_000;

export function pollEnvironments(environment: string): Environment[] {
  if (environment === "production") return ["production"];
  if (environment === "staging") return ["staging", "development"];
  return [];
}

/** Hub and Bookie intentionally reuse their SMTP check for 30 minutes to avoid account lockout. */
export function currentObservation(app: AppId, check: Pick<ObservedCheck, "feature" | "checkedAt">, now: number) {
  const age = now - Date.parse(check.checkedAt);
  const cachedEmail = (app === "csk-hub" || app === "csk-bookie") && check.feature === "email";
  const limit = cachedEmail ? 35 * 60_000 : pollFreshnessMs;
  return age >= -clockSkewMs && age <= limit;
}

export function domainWait(app: AppId, environment: Environment, feature: string, reason: string | undefined) {
  return (
    environment === "production" &&
    ((app === "csk-bookie" && feature === "website") || (app === "chalmers-sangkor" && feature === "public-address")) &&
    Boolean(reason?.startsWith("http_4"))
  );
}
