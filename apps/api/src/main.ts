import { logCrashes } from "@chalmers-choir/logging";
import { answers, reportChecks } from "@chalmers-choir/maintenance/checks";
import { createApp } from "./app";
import { createAccess } from "./auth/access";
import { createGitHub } from "./auth/github";
import { createHub } from "./auth/hub";
import { readConfig } from "./config";
import { log } from "./log";
import { createOverview } from "./overview";
import { sampleOverview } from "./sample";

logCrashes(log);

// Read through a copy: the build replaces process.env.NODE_ENV with the build's own value.
const env = { ...process.env };
const config = readConfig(env);
const { auth } = config;

const app = createApp({
  runtime: config.runtime,
  access: createAccess({
    hub: createHub(auth),
    operator: config.github && { github: createGitHub(config.github), cookies: config.github.cookies },
    cookies: auth.cookies,
    localSignIn: config.localSignIn,
  }),
  readOverview: config.lokiUrl ? createOverview(config.lokiUrl) : async () => sampleOverview(),
  ...(!auth.local && { origin: auth.origin.origin, webRoot: env.WEB_ROOT ?? "./web" }),
});

const server = Bun.serve({
  hostname: auth.local ? "127.0.0.1" : "0.0.0.0",
  port: config.port,
  fetch: app.fetch,
});

const stopChecks = auth.local
  ? undefined
  : reportChecks(
      [
        { feature: "public-address", run: answers(`${auth.origin.origin}/api/health`) },
        ...(auth.config
          ? [{ feature: "hub-sign-in", run: answers(`${auth.config.expectedIssuer}/.well-known/openid-configuration`) }]
          : []),
        { feature: "logs", run: answers(`${config.lokiUrl}/ready`) },
      ],
      (result) => log.info("feature.checked", result),
    );

async function stop(signal: string) {
  log.info("app.stopping", { signal });
  stopChecks?.();
  await server.stop();
  process.exit(0);
}
process.once("SIGTERM", () => stop("SIGTERM"));
process.once("SIGINT", () => stop("SIGINT"));

log.info("app.started", { url: server.url.href, data: config.lokiUrl ? "live" : "sample" });
