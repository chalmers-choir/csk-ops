import {
  cookieSessions,
  createAuthCookies,
  isLoginTransaction,
  type HubIdentity,
  type LoginTransaction,
} from "@chalmers-choir/auth";
import { isPagePath } from "@csk-ops/shared/targets";
import type { MiddlewareHandler } from "hono";
import { Hono } from "hono";
import * as z from "zod";
import { log } from "../log";
import type { Hub } from "./hub";

export type User = { id: string; name: string | null; identity?: HubIdentity };
export type AccessEnv = { Variables: { user: User } };

const userSchema = z.object({
  id: z.string().min(1),
  name: z.string().nullable(),
  identity: z.object({ issuer: z.string(), subject: z.string().min(1), sid: z.string().min(1).optional() }).optional(),
});

type SignInTransaction = LoginTransaction & { returnTo: string };
function isTransaction(value: unknown): value is SignInTransaction {
  if (!isLoginTransaction(value)) return false;
  const { returnTo } = value as Partial<SignInTransaction>;
  return typeof returnTo === "string" && isPagePath(returnTo);
}

/** Where a failed sign-in ends up. The web app explains the reason. */
const failed = (reason: "refused" | "failed") => `/?sign-in=${reason}`;

/** Sign-in through Hub, or without it on a developer's computer, where `hub` is undefined. */
export function createAccess({
  hub,
  cookieSecret,
  origin,
  now = Date.now,
}: {
  hub: Hub | undefined;
  cookieSecret: string;
  origin: URL;
  now?: () => number;
}) {
  if ((hub && origin.protocol !== "https:") || (!hub && origin.protocol !== "http:"))
    throw new Error("Hub sign-in requires HTTPS; local sign-in requires loopback HTTP");
  const cookies = createAuthCookies({ origin, cookieSecret, repository: "csk-ops" }, now);
  function isUser(value: unknown): value is User {
    const parsed = userSchema.safeParse(value);
    if (!parsed.success) return false;
    const { id, identity } = parsed.data;
    return hub ? identity?.issuer === hub.issuer && identity.subject === id : id === "local" && !identity;
  }
  // CSK Ops has no database. A current Hub role is checked at sign-in; the shared signed cookie
  // expires after 12 hours. No Hub back-channel revocation is possible without server state.
  const session = cookieSessions(cookies, isUser, now);

  /** Everything CSK Ops shows needs this. Maintenance commands will need a stricter check of their own. */
  const requireViewer: MiddlewareHandler<AccessEnv> = async (c, next) => {
    const current = await session.read(cookies.read("session", c.req.header("cookie")));
    if (!current) return c.json({ error: "Sign in first." }, 401);
    c.set("user", current.data);
    return next();
  };

  const routes = new Hono();

  routes.get("/sign-in", async (c) => {
    const wanted = c.req.query("returnTo") ?? "/";
    const returnTo = isPagePath(wanted) ? wanted : "/";
    if (!hub) {
      const user = { id: "local", name: "Local developer" };
      c.header("Set-Cookie", (await session.start(user)).cookie, { append: true });
      log.audit("auth.signed_in", { actorId: user.id, method: "local" });
      return c.redirect(returnTo, 303);
    }
    try {
      const started = await hub.begin();
      const value = cookies.seal("login", { ...started.transaction, returnTo }, started.transaction.startedAt);
      c.header("Set-Cookie", cookies.set("login", value, started.transaction.startedAt), { append: true });
      return c.redirect(started.url, 303);
    } catch {
      log.warn("auth.sign_in_failed", { reason: "start_failed" });
      return c.redirect(failed("failed"), 303);
    }
  });

  routes.get("/callback", async (c) => {
    const started = cookies.open("login", cookies.read("login", c.req.header("cookie")), isTransaction);
    c.header("Set-Cookie", cookies.clear("login"), { append: true });
    if (!hub || !started) {
      log.warn("auth.sign_in_failed", { reason: "expired" });
      return c.redirect(failed("failed"), 303);
    }
    try {
      const { allowed, ...user } = await hub.finish(new URL(c.req.url).search, started.data);
      if (!allowed || !isUser(user)) {
        log.audit("auth.sign_in_refused", { reason: "role_denied" });
        return c.redirect(failed("refused"), 303);
      }
      c.header("Set-Cookie", (await session.start(user)).cookie, { append: true });
      log.audit("auth.signed_in", { actorId: user.id, method: "hub" });
      return c.redirect(started.data.returnTo, 303);
    } catch {
      log.warn("auth.sign_in_failed", { reason: "exchange_failed" });
      return c.redirect(failed("failed"), 303);
    }
  });

  routes.post("/sign-out", async (c) => {
    const current = await session.read(cookies.read("session", c.req.header("cookie")));
    c.header("Set-Cookie", await session.end(), { append: true });
    log.audit("auth.signed_out", current ? { actorId: current.data.id } : {});
    return c.body(null, 204);
  });

  return { routes, requireViewer };
}

export type Access = ReturnType<typeof createAccess>;
