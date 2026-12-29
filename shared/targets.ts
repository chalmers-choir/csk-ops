/** Every app and environment CSK Ops knows. This is the only list: a new app is added here. */

export const environments = ["production", "staging", "development"] as const;
export type Environment = (typeof environments)[number];

export const apps = [
  { id: "csk-hub", name: "Hub", host: "portal" },
  { id: "csk-bookie", name: "Bookie", host: "bookie" },
  { id: "chalmers-sangkor", name: "Website", host: "" },
  { id: "klokkylen", name: "Klokkylen", host: "klokkylen" },
  { id: "utantill", name: "Utantill", host: "utantill" },
] as const;

/** The app's repository, which also names its stack and its images. */
export type AppId = (typeof apps)[number]["id"];

export const environmentNames: Record<Environment, string> = {
  production: "Production",
  staging: "Staging",
  development: "Dev",
};

const hostPrefixes: Record<Environment, string> = { production: "", staging: "staging", development: "dev" };
const stackSuffixes: Record<Environment, string> = { production: "", staging: "-staging", development: "-dev" };

/** The public address, such as `https://staging-bookie.chalmerssangkor.se`. */
export function addressOf(app: AppId, environment: Environment) {
  const name = [hostPrefixes[environment], apps.find(({ id }) => id === app)!.host].filter(Boolean).join("-");
  return `https://${name ? `${name}.` : ""}chalmerssangkor.se`;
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
