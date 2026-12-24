import { isPagePath } from "@csk-ops/shared/targets";
import type { MiddlewareHandler } from "hono";
import { Hono } from "hono";
import * as z from "zod";
import { log } from "../log";
import { signedCookie } from "./cookies";
import type { Hub } from "./hub";

export type User = { id: string; name: string | null };
export type AccessEnv = { Variables: { user: User } };

/** Where a failed sign-in ends up. The web app explains the reason. */
const failed = (reason: "refused" | "failed") => `/?sign-in=${reason}`;

/** Sign-in through Hub, or without it on a developer's computer, where `hub` is undefined. */
export function createAccess({ hub, cookieSecret }: { hub: Hub | undefined; cookieSecret: string }) {
  const cookie = { secret: cookieSecret, secure: Boolean(hub) };
  // Hub is asked again every day, so someone who loses access is out by then. Grafana does the same.
  const session = signedCookie("csk-ops-session", z.object({ id: z.string(), name: z.string().nullable() }), {
    ...cookie,
    seconds: 24 * 60 * 60,
  });
  const transaction = signedCookie(
    "csk-ops-sign-in",
    z.object({ verifier: z.string(), state: z.string(), nonce: z.string(), returnTo: z.string() }),
    { ...cookie, seconds: 10 * 60 },
  );

  /** Everything CSK Ops shows needs this. Maintenance commands will need a stricter check of their own. */
  const requireViewer: MiddlewareHandler<AccessEnv> = async (c, next) => {
    const user = await session.read(c);
    if (!user) return c.json({ error: "Sign in first." }, 401);
    c.set("user", user);
    return next();
  };

  const routes = new Hono();

  routes.get("/sign-in", async (c) => {
    const wanted = c.req.query("returnTo") ?? "/";
    const returnTo = isPagePath(wanted) ? wanted : "/";
    if (!hub) {
      await session.write(c, { id: "local", name: "Local developer" });
      return c.redirect(returnTo, 303);
    }
    try {
      const started = await hub.begin();
      await transaction.write(c, { ...started.transaction, returnTo });
      return c.redirect(started.url, 303);
    } catch (error) {
      log.error("auth.sign_in_failed", { reason: "start_failed", err: error });
      return c.redirect(failed("failed"), 303);
    }
  });

  routes.get("/callback", async (c) => {
    const started = await transaction.read(c);
    transaction.clear(c);
    if (!hub || !started) {
      log.warn("auth.sign_in_failed", { reason: "expired" });
      return c.redirect(failed("failed"), 303);
    }
    try {
      const { allowed, ...user } = await hub.finish(new URL(c.req.url).search, started);
      if (!allowed) {
        log.audit("auth.sign_in_refused", { actorId: user.id });
        return c.redirect(failed("refused"), 303);
      }
      await session.write(c, user);
      log.audit("auth.signed_in", { actorId: user.id });
      return c.redirect(started.returnTo, 303);
    } catch (error) {
      log.error("auth.sign_in_failed", { reason: "exchange_failed", err: error });
      return c.redirect(failed("failed"), 303);
    }
  });

  routes.post("/sign-out", (c) => {
    session.clear(c);
    return c.body(null, 204);
  });

  return { routes, requireViewer };
}

export type Access = ReturnType<typeof createAccess>;
