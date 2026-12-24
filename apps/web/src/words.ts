import type {
  AppStatus,
  Deployment,
  EnvironmentState,
  EnvironmentStatus,
  FeatureCheck,
} from "@csk-ops/shared/overview";
import { environmentNames } from "@csk-ops/shared/targets";

export const stateNames: Record<EnvironmentState, string> = {
  works: "Works",
  waiting: "Waits for the domain",
  failing: "Something fails",
  "no-reports": "No reports",
  down: "Down",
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

export function isUpdating({ version, wantedVersion }: EnvironmentStatus) {
  return Boolean(version && wantedVersion && version !== wantedVersion);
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
  const problems = inState("failing", "no-reports");
  if (problems.length) {
    return {
      good: false,
      text: `${list.format(problems)} ${problems.length > 1 ? "have" : "has"} a problem in production`,
    };
  }
  return { good: true, text: "Everything works in production" };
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
