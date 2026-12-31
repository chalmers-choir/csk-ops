import { applicationOrigin, type DeploymentTier } from "@chalmers-choir/runtime";
import * as z from "zod";

/** Every app and environment CSK Ops monitors. Canonical origins belong to shared runtime. */

export const environments = ["production", "staging", "development"] as const satisfies readonly DeploymentTier[];
export type Environment = (typeof environments)[number];

export const apps = [
  { id: "csk-hub", name: "Hub" },
  { id: "csk-bookie", name: "Bookie" },
  { id: "chalmers-sangkor", name: "Website" },
  { id: "klokkylen", name: "Klokkylen" },
  { id: "utantill", name: "Utantill" },
] as const;

/** The app's repository, which also names its stack and its images. */
export type AppId = (typeof apps)[number]["id"];
export const appIdSchema = z.enum(apps.map(({ id }) => id));
export const environmentSchema = z.enum(environments);

export const environmentNames: Record<Environment, string> = {
  production: "Production",
  staging: "Staging",
  development: "Dev",
};

const stackSuffixes: Record<Environment, string> = { production: "", staging: "-staging", development: "-dev" };

/** The public address, such as `https://staging-bookie.chalmerssangkor.se`. */
export function addressOf(app: AppId, environment: Environment) {
  return applicationOrigin(app, environment);
}

export function stackOf(app: AppId, environment: Environment) {
  return app + stackSuffixes[environment];
}

/** The path of a page in the web app. Sign-in returns to these and nothing else, and the alerts link to them. */
export function isPagePath(path: string) {
  const [, app, environment] = /^\/([a-z-]*)(?:#([a-z]+))?$/.exec(path) ?? [];
  if (app === undefined) return false;
  if (["infrastructure", "tools", "maintenance"].includes(app)) return !environment;
  return (app === "" || isAppId(app)) && (!environment || environments.some((name) => name === environment));
}

export function isAppId(value: string): value is AppId {
  return apps.some(({ id }) => id === value);
}
