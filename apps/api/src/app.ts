import { requestLogger } from "@chalmers-choir/logging/hono";
import { diagnosticKinds, type DiagnosticKind } from "@csk-ops/shared/diagnostics";
import type { Runtime, Session } from "@csk-ops/shared/overview";
import { environments, isAppId, type Environment } from "@csk-ops/shared/targets";
import { serveStatic } from "@hono/bun";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { csrf } from "hono/csrf";
import { HTTPException } from "hono/http-exception";
import { secureHeaders } from "hono/secure-headers";
import type { Access, AccessEnv } from "./auth/access";
import { log } from "./log";
import { MaintenanceRefusal, type Maintenance } from "./maintenance";
import { maintenanceRoutes } from "./maintenance-routes";
import { operatorTools } from "./operator-tools";
import type { ReadOverview } from "./overview";
import type { ReadDiagnostics } from "./sources/diagnostics";
import { pollEnvironments } from "./sources/feature-policy";
import type { FeaturePoller } from "./sources/feature-poller";

export type AppOptions = {
  runtime: Runtime;
  access: Access;
  readOverview: ReadOverview;
  readDiagnostics?: ReadDiagnostics;
  reloadFeatures?: FeaturePoller["reload"];
  maintenance?: Maintenance;
  /** The public origin, which a browser's writes must come from. */
  origin?: string;
  /** The built web app. Left out in development, where Vite serves it. */
  webRoot?: string;
};

export function createApp({
  runtime,
  access,
  readOverview,
  readDiagnostics,
  reloadFeatures,
  maintenance,
  origin,
  webRoot,
}: AppOptions) {
  const app = new Hono<AccessEnv>();
  app.use(requestLogger(log));
  app.use(
    secureHeaders({
      contentSecurityPolicy: {
        defaultSrc: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'none'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
      },
      referrerPolicy: "no-referrer",
      strictTransportSecurity: "max-age=31536000; includeSubDomains",
      xFrameOptions: "DENY",
    }),
  );
  app.onError((error, c) => {
    // A refusal by middleware, such as a write from another site.
    if (error instanceof HTTPException) return error.getResponse();
    if (error instanceof MaintenanceRefusal) return c.json({ error: error.reason }, error.status);
    log.error("request.failed", { err: error });
    return c.json({ error: "Something went wrong." }, 500);
  });

  const api = new Hono<AccessEnv>();
  api.use(async (c, next) => {
    c.header("Cache-Control", "no-store");
    await next();
  });
  api.use(bodyLimit({ maxSize: 64 * 1024 }), csrf(origin ? { origin } : undefined));

  // Open without signing in: health and sign-in. Everything registered after requireViewer needs a session.
  api.get("/health", (c) => c.json({ status: "ok", ...runtime }));
  api.route("/auth", access.routes);
  api.use(access.requireViewer);
  api.get("/session", (c) => {
    const { name, role } = c.var.user;
    const session: Session = role === "operator" ? { name, role, tools: operatorTools } : { name, role };
    return c.json(session);
  });
  api.get("/overview", async (c) => c.json(await readOverview()));
  api.use("/diagnostics/*", access.requireOperator);
  api.get("/diagnostics/:app/:environment/:kind", async (c) => {
    const { app: targetApp, environment, kind } = c.req.param();
    if (
      !isAppId(targetApp) ||
      !environments.includes(environment as Environment) ||
      !diagnosticKinds.includes(kind as DiagnosticKind)
    )
      return c.json({ error: "Not found." }, 404);
    if (kind === "storage-inventory")
      log.audit("diagnostics.inventory_requested", {
        actorId: c.var.user.id,
        targetApp,
        targetEnvironment: environment,
      });
    const answer = await readDiagnostics?.(targetApp, environment as Environment, kind as DiagnosticKind);
    return c.json(answer ?? { state: "unconfigured" });
  });
  api.post("/diagnostics/:app/:environment/feature-health/reload", async (c) => {
    const { app: targetApp, environment } = c.req.param();
    if (!isAppId(targetApp) || !environments.includes(environment as Environment))
      return c.json({ error: "Not found." }, 404);
    if (
      !origin ||
      c.req.header("origin") !== origin ||
      !pollEnvironments(runtime.environment ?? "").includes(environment as Environment)
    )
      return c.json({ error: "Feature reload is not allowed for this environment." }, 403);
    if (!reloadFeatures) return c.json({ error: "Feature reload unavailable." }, 503);
    log.audit("diagnostics.feature_reload_requested", {
      actorId: c.var.user.id,
      targetApp,
      targetEnvironment: environment,
    });
    return c.json(await reloadFeatures(targetApp, environment as Environment));
  });
  api.use("/maintenance/*", access.requireOperator);
  if (maintenance) api.route("/maintenance", maintenanceRoutes(maintenance, origin));
  api.all("*", (c) => c.json({ error: "Not found." }, 404));
  app.route("/api", api);

  if (webRoot) {
    app.use(
      "/assets/*",
      serveStatic({
        root: webRoot,
        onFound: (_, c) => c.header("Cache-Control", "public, max-age=31536000, immutable"),
      }),
    );
    // Asks for the page again after a release, since it names the current files in /assets.
    const onFound = (_: string, c: Context) => c.header("Cache-Control", "no-cache");
    app.use(serveStatic({ root: webRoot, onFound }));
    app.get("*", serveStatic({ root: webRoot, path: "index.html", onFound }));
  }
  return app;
}
