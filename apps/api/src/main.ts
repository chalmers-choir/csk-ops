import { logCrashes } from "@chalmers-choir/logging";
import { answers, reportChecks } from "@chalmers-choir/maintenance/checks";
import { createApp } from "./app";
import { createAccess } from "./auth/access";
import { createHub } from "./auth/hub";
import { readConfig } from "./config";
import { log } from "./log";
import { createOverview } from "./overview";
import { sampleOverview } from "./sample";

logCrashes(log);

// Read through a copy: the build replaces process.env.NODE_ENV with the build's own value.
const env = { ...process.env };
const config = readConfig(env);

const app = createApp({
  runtime: config.runtime,
  access: createAccess({
    hub: config.local ? undefined : createHub(config.hub),
    cookieSecret: config.cookieSecret,
    origin: config.local ? new URL("http://127.0.0.1") : config.hub.origin,
  }),
  readOverview: config.lokiUrl ? createOverview(config.lokiUrl) : async () => sampleOverview(),
  ...(!config.local && { origin: config.hub.origin.origin, webRoot: env.WEB_ROOT ?? "./web" }),
});

const server = Bun.serve({
  hostname: config.local ? "127.0.0.1" : "0.0.0.0",
  port: config.port,
  fetch: app.fetch,
});

const stopChecks = config.local
  ? undefined
  : reportChecks(
      [
        { feature: "public-address", run: answers(`${config.hub.origin.origin}/api/health`) },
        { feature: "hub-sign-in", run: answers(`${config.hub.expectedIssuer}/.well-known/openid-configuration`) },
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
