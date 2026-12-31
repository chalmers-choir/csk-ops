import {
  cookieSessions,
  type createAuthCookies,
  isLoginTransaction,
  type LoginTransaction,
} from "@chalmers-choir/auth";
import { actorIdPattern, intentIdPattern } from "@csk-ops/shared/maintenance";
import { isPagePath } from "@csk-ops/shared/targets";
import { OpenAPIHono } from "@hono/zod-openapi";
import type { MiddlewareHandler } from "hono";
import * as z from "zod";
import {
  callbackRoute,
  githubCallbackRoute,
  githubMaintenanceRoute,
  githubSignInRoute,
  providersRoute,
  signInRoute,
  signOutRoute,
} from "../contracts";
import { log } from "../log";
import type { Maintenance } from "../maintenance";
import { isGitHubTransaction, type GitHub, type GitHubTransaction } from "./github";
import type { Hub } from "./hub";

const userSchema = z.discriminatedUnion("provider", [
  z.object({
    provider: z.literal("hub"),
    role: z.literal("viewer"),
    id: z.string().min(1),
    name: z.string().nullable(),
    identity: z.object({ issuer: z.string(), subject: z.string().min(1), sid: z.string().min(1).optional() }),
  }),
  z.object({
    provider: z.literal("github"),
    role: z.literal("operator"),
    id: z.string().regex(/^github:[1-9]\d*$/),
    name: z.string().min(1),
    team: z.string(),
  }),
  z.object({ provider: z.literal("local"), role: z.literal("viewer"), id: z.literal("local"), name: z.string() }),
]);
export type User = z.infer<typeof userSchema>;
export type AccessEnv = { Variables: { user: User } };

type SignInTransaction = { returnTo: string } & (
  | { provider: "hub"; transaction: LoginTransaction }
  | { provider: "github"; transaction: GitHubTransaction }
  | { provider: "github-maintenance"; transaction: GitHubTransaction; intentId: string; actorId: string }
);
function isTransaction(value: unknown): value is SignInTransaction {
  if (!value || typeof value !== "object") return false;
  const { provider, transaction, returnTo } = value as Partial<SignInTransaction>;
  const { intentId, actorId } = value as Partial<{ intentId: string; actorId: string }>;
  return (
    typeof returnTo === "string" &&
    isPagePath(returnTo) &&
    ((provider === "hub" && isLoginTransaction(transaction)) ||
      (provider === "github" && isGitHubTransaction(transaction)) ||
      (provider === "github-maintenance" &&
        returnTo === "/maintenance" &&
        isGitHubTransaction(transaction) &&
        typeof intentId === "string" &&
        intentIdPattern.test(intentId) &&
        typeof actorId === "string" &&
        actorIdPattern.test(actorId)))
  );
}

/** Where a failed sign-in ends up. The web app explains the reason. */
const failed = (reason: "refused" | "failed") => `/?sign-in=${reason}`;

/** Hub grants viewing only. Operators sign in directly through GitHub; sample-only local development is separate. */
export function createAccess({
  hub,
  operator,
  cookies,
  localSignIn = false,
  maintenance,
  now = Date.now,
}: {
  hub: Hub | undefined;
  operator?: { github: GitHub; cookies: ReturnType<typeof createAuthCookies> };
  cookies: ReturnType<typeof createAuthCookies>;
  localSignIn?: boolean;
  maintenance?: Pick<
    Maintenance,
    "beginAuthorization" | "awaitingAuthorization" | "authorize" | "cancel" | "revokeActor"
  >;
  now?: () => number;
}) {
  const github = operator?.github;
  if (!hub && !github && !localSignIn) throw new Error("Missing sign-in provider");
  function isUser(value: unknown): value is User {
    const parsed = userSchema.safeParse(value);
    if (!parsed.success) return false;
    const user = parsed.data;
    if (user.provider === "hub")
      return !!hub && user.identity.issuer === hub.issuer && user.identity.subject === user.id;
    if (user.provider === "github") return !!github && user.team === github.team;
    return localSignIn && !hub && !github;
  }
  // Both sessions use the same cookie name, but the role-specific validators and lifetimes are separate.
  // Disabling a provider invalidates its sessions. Individual early revocation requires server state.
  const viewerSession = cookieSessions(
    cookies,
    (value): value is User => isUser(value) && value.role === "viewer",
    now,
  );
  const operatorSession =
    operator &&
    cookieSessions(operator.cookies, (value): value is User => isUser(value) && value.role === "operator", now);
  async function readSession(header: string | undefined) {
    const value = cookies.read("session", header);
    return (await viewerSession.read(value)) ?? (await operatorSession?.read(value));
  }

  /** Everything CSK Ops shows needs this. */
  const requireViewer: MiddlewareHandler<AccessEnv> = async (c, next) => {
    const current = await readSession(c.req.header("cookie"));
    if (!current) return c.json({ error: "Sign in first." }, 401);
    c.set("user", current.data);
    return next();
  };
  /** For future sensitive routes, after requireViewer. Writes also need fresh re-authorization. */
  const requireOperator: MiddlewareHandler<AccessEnv> = async (c, next) => {
    if (c.var.user?.role !== "operator") return c.json({ error: "Operator sign-in required." }, 403);
    return next();
  };

  const routes = new OpenAPIHono();
  routes.openapi(providersRoute, (c) => c.json({ hub: !!hub, github: !!github, local: localSignIn }));

  function returnPath(wanted: string | undefined) {
    return wanted && isPagePath(wanted) ? wanted : "/";
  }

  routes.openAPIRegistry.registerPath(signInRoute);
  routes.get(signInRoute.getRoutingPath(), async (c) => {
    const returnTo = returnPath(c.req.query("returnTo"));
    if (!hub && !github && localSignIn) {
      const user = { id: "local", name: "Local developer", provider: "local", role: "viewer" } as const;
      c.header("Set-Cookie", (await viewerSession.start(user)).cookie, { append: true });
      log.audit("auth.signed_in", { actorId: user.id, method: "local" });
      return c.redirect(returnTo, 303);
    }
    if (!hub) return c.redirect(failed("failed"), 303);
    try {
      const started = await hub.begin();
      const value = cookies.seal(
        "login",
        { provider: "hub", transaction: started.transaction, returnTo },
        started.transaction.startedAt,
      );
      c.header("Set-Cookie", cookies.set("login", value, started.transaction.startedAt), { append: true });
      return c.redirect(started.url, 303);
    } catch {
      log.warn("auth.sign_in_failed", { reason: "start_failed", method: "hub" });
      return c.redirect(failed("failed"), 303);
    }
  });
  routes.openAPIRegistry.registerPath(githubSignInRoute);
  routes.get(githubSignInRoute.getRoutingPath(), (c) => {
    if (!github) return c.redirect(failed("failed"), 303);
    try {
      const started = github.begin();
      const returnTo = returnPath(c.req.query("returnTo"));
      const value = cookies.seal(
        "login",
        { provider: "github", transaction: started.transaction, returnTo },
        started.transaction.startedAt,
      );
      c.header("Set-Cookie", cookies.set("login", value, started.transaction.startedAt), { append: true });
      return c.redirect(started.url, 303);
    } catch {
      log.warn("auth.sign_in_failed", { reason: "start_failed", method: "github" });
      return c.redirect(failed("failed"), 303);
    }
  });

  /** The existing OAuth callback rechecks identity and team without replacing the operator session. */
  routes.openAPIRegistry.registerPath(githubMaintenanceRoute);
  routes.get(githubMaintenanceRoute.getRoutingPath(), async (c) => {
    const current = await readSession(c.req.header("cookie"));
    const intentId = c.req.query("intentId");
    if (
      !current ||
      current.data.provider !== "github" ||
      !github ||
      !intentId ||
      !intentIdPattern.test(intentId) ||
      !maintenance?.beginAuthorization(intentId, current.data.id)
    )
      return c.redirect("/maintenance#authorization-failed", 303);
    try {
      const started = github.begin();
      const value = cookies.seal(
        "login",
        {
          provider: "github-maintenance",
          transaction: started.transaction,
          returnTo: "/maintenance",
          intentId,
          actorId: current.data.id,
        },
        started.transaction.startedAt,
      );
      c.header("Set-Cookie", cookies.set("login", value, started.transaction.startedAt), { append: true });
      return c.redirect(started.url, 303);
    } catch {
      maintenance.cancel(intentId, current.data.id);
      return c.redirect("/maintenance#authorization-failed", 303);
    }
  });

  routes.openAPIRegistry.registerPath(callbackRoute);
  routes.get(callbackRoute.getRoutingPath(), async (c) => {
    const started = cookies.open("login", cookies.read("login", c.req.header("cookie")), isTransaction);
    c.header("Set-Cookie", cookies.clear("login"), { append: true });
    if (!hub || started?.data.provider !== "hub") {
      log.warn("auth.sign_in_failed", { reason: "invalid_transaction", method: "hub" });
      return c.redirect(failed("failed"), 303);
    }
    try {
      const { allowed, ...identity } = await hub.finish(new URL(c.req.url).search, started.data.transaction);
      const user = { ...identity, provider: "hub", role: "viewer" } as const;
      if (!allowed || !isUser(user)) {
        log.audit("auth.sign_in_refused", { reason: "role_denied", method: "hub" });
        return c.redirect(failed("refused"), 303);
      }
      c.header("Set-Cookie", (await viewerSession.start(user)).cookie, { append: true });
      log.audit("auth.signed_in", { actorId: user.id, method: "hub" });
      return c.redirect(started.data.returnTo, 303);
    } catch {
      log.warn("auth.sign_in_failed", { reason: "exchange_failed", method: "hub" });
      return c.redirect(failed("failed"), 303);
    }
  });
  routes.openAPIRegistry.registerPath(githubCallbackRoute);
  routes.get(githubCallbackRoute.getRoutingPath(), async (c) => {
    const started = cookies.open("login", cookies.read("login", c.req.header("cookie")), isTransaction);
    c.header("Set-Cookie", cookies.clear("login"), { append: true });
    if (started?.data.provider === "github-maintenance") {
      const { intentId, actorId, transaction } = started.data;
      const current = await readSession(c.req.header("cookie"));
      if (
        !github ||
        !current ||
        current.data.provider !== "github" ||
        current.data.id !== actorId ||
        !maintenance?.awaitingAuthorization(intentId, actorId)
      )
        return c.redirect("/maintenance#authorization-failed", 303);
      try {
        const { allowed, id } = await github.finish(new URL(c.req.url).search, transaction);
        if (allowed && id === actorId && maintenance.authorize(intentId, actorId))
          return c.redirect("/maintenance#" + intentId, 303);
      } catch {
        // The intent is never authorized if exchange or membership verification fails.
      }
      maintenance.cancel(intentId, actorId);
      log.audit("maintenance.authorization_refused", { actorId, commandRequestId: intentId });
      return c.redirect("/maintenance#authorization-failed", 303);
    }
    if (!github || !operatorSession || started?.data.provider !== "github") {
      log.warn("auth.sign_in_failed", { reason: "invalid_transaction", method: "github" });
      return c.redirect(failed("failed"), 303);
    }
    try {
      const { allowed, ...user } = await github.finish(new URL(c.req.url).search, started.data.transaction);
      if (!allowed || !isUser(user)) {
        log.audit("auth.sign_in_refused", { reason: "team_denied", method: "github" });
        return c.redirect(failed("refused"), 303);
      }
      c.header("Set-Cookie", (await operatorSession.start(user)).cookie, { append: true });
      log.audit("auth.signed_in", { actorId: user.id, method: "github" });
      return c.redirect(started.data.returnTo, 303);
    } catch {
      log.warn("auth.sign_in_failed", { reason: "exchange_failed", method: "github" });
      return c.redirect(failed("failed"), 303);
    }
  });

  routes.openAPIRegistry.registerPath(signOutRoute);
  routes.post(signOutRoute.getRoutingPath(), async (c) => {
    const current = await readSession(c.req.header("cookie"));
    c.header("Set-Cookie", await viewerSession.end(), { append: true });
    c.header("Set-Cookie", cookies.clear("login"), { append: true });
    if (current?.data.provider === "github") maintenance?.revokeActor(current.data.id);
    log.audit("auth.signed_out", current ? { actorId: current.data.id } : {});
    return c.body(null, 204);
  });

  return { routes, requireViewer, requireOperator };
}

export type Access = ReturnType<typeof createAccess>;
