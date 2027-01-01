import { logCrashes } from "@chalmers-choir/logging";
import { answers, reportChecks } from "@chalmers-choir/maintenance/checks";
import { createApp } from "./app";
import { createAccess } from "./auth/access";
import { createGitHub } from "./auth/github";
import { createHub } from "./auth/hub";
import { readConfig } from "./config";
import { initializeLogging, log } from "./log";
import { createMaintenance } from "./maintenance";
import { createOverview } from "./overview";
import { sampleOverview } from "./sample";
import { createDiagnostics } from "./sources/diagnostics";
import { startLiveFeaturePoller } from "./sources/feature-poller";
import { createMaintenanceGateway } from "./sources/maintenance";

logCrashes({ fatal: (...args) => log.fatal(...args) });

// Read through a copy: the build replaces process.env.NODE_ENV with the build's own value.
const env = { ...process.env };
const config = readConfig(env);
const { auth, runtime } = config;
initializeLogging(runtime.public, env);

const readDiagnostics = createDiagnostics(config.diagnosticsClients);
const maintenance =
  runtime.mode === "deployed" && config.github
    ? createMaintenance(runtime.environment, createMaintenanceGateway(runtime.environment, config.diagnosticsClients), {
        invalidateDiagnostics: readDiagnostics.invalidateTarget,
      })
    : undefined;
const featurePoller =
  runtime.mode === "deployed" && config.lokiUrl
    ? startLiveFeaturePoller(
        runtime.environment,
        readDiagnostics,
        (tier) => Boolean(config.diagnosticsClients[tier]),
        config.lokiUrl,
      )
    : undefined;

const app = createApp({
  runtime: config.health,
  access: createAccess({
    hub: createHub(auth),
    operator: config.github && { github: createGitHub(config.github), cookies: config.github.cookies },
    cookies: auth.cookies,
    localSignIn: config.localSignIn,
    maintenance,
  }),
  readOverview: config.lokiUrl ? createOverview(config.lokiUrl, featurePoller?.recent) : async () => sampleOverview(),
  reloadFeatures: featurePoller?.reload,
  readDiagnostics,
  maintenance,
  origin: runtime.origin,
  ...(runtime.mode === "deployed" && { webRoot: env.WEB_ROOT ?? "./web" }),
});

const server = Bun.serve({
  hostname: runtime.mode === "deployed" ? "0.0.0.0" : "127.0.0.1",
  port: runtime.port ?? 3000,
  fetch(request, server) {
    // Token discovery and a cold feature check can take longer than Bun's default request idle timeout.
    const pathname = new URL(request.url).pathname;
    if (pathname.startsWith("/api/diagnostics/")) server.timeout(request, pathname.endsWith("/reload") ? 90 : 65);
    if (pathname.startsWith("/api/maintenance/")) server.timeout(request, 120);
    return app.fetch(request);
  },
});

const stopChecks =
  runtime.mode !== "deployed"
    ? undefined
    : reportChecks(
        [
          { feature: "public-address", run: answers(`${runtime.origin}/api/health`) },
          ...(auth.config
            ? [
                {
                  feature: "hub-sign-in",
                  run: answers(`${auth.config.expectedIssuer}/.well-known/openid-configuration`),
                },
              ]
            : []),
          { feature: "logs", run: answers(`${config.lokiUrl}/ready`) },
        ],
        (result) => log.info("feature.checked", result),
      );

async function stop(signal: string) {
  log.info("app.stopping", { signal });
  stopChecks?.();
  await Promise.all([featurePoller?.stop(), server.stop()]);
  process.exit(0);
}
process.once("SIGTERM", () => stop("SIGTERM"));
process.once("SIGINT", () => stop("SIGINT"));

log.info("app.started", { url: server.url.href, data: config.lokiUrl ? "live" : "sample" });
