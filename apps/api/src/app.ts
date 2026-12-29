import { requestLogger } from "@chalmers-choir/logging/hono";
import type { Runtime, Session } from "@csk-ops/shared/overview";
import { serveStatic } from "@hono/bun";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { csrf } from "hono/csrf";
import { HTTPException } from "hono/http-exception";
import { secureHeaders } from "hono/secure-headers";
import type { Access, AccessEnv } from "./auth/access";
import { log } from "./log";
import { operatorTools } from "./operator-tools";
import type { ReadOverview } from "./overview";

export type AppOptions = {
  runtime: Runtime;
  access: Access;
  readOverview: ReadOverview;
  /** The public origin, which a browser's writes must come from. */
  origin?: string;
  /** The built web app. Left out in development, where Vite serves it. */
  webRoot?: string;
};

export function createApp({ runtime, access, readOverview, origin, webRoot }: AppOptions) {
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
