import { intentIdPattern, storageCleanupCommand } from "@csk-ops/shared/maintenance";
import { environments, isAppId, type AppId } from "@csk-ops/shared/targets";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import * as z from "zod";
import type { AccessEnv } from "./auth/access";
import type { Maintenance } from "./maintenance";

const target = z.strictObject({
  app: z.custom<AppId>((value) => typeof value === "string" && isAppId(value)),
  environment: z.enum(environments),
  expectedVersion: z.string().regex(/^[a-zA-Z0-9._+-]{1,128}$/),
  commandId: z.literal(storageCleanupCommand),
});
const confirmation = z.strictObject({ confirm: z.literal(true) });

/** Mounted only after session and operator checks. A browser write must have the exact configured origin. */
export function maintenanceRoutes(maintenance: Maintenance, origin: string | undefined) {
  const routes = new Hono<AccessEnv>();
  routes.use(bodyLimit({ maxSize: 2048 }));
  routes.use(async (c, next) => {
    if (c.req.method === "POST" && (!origin || c.req.header("origin") !== origin))
      return c.json({ error: "Request origin not allowed." }, 403);
    await next();
  });
  routes.get("/catalog/:app/:environment", async (c) => {
    const { app, environment } = c.req.param();
    const tier = z.enum(environments).safeParse(environment);
    if (!isAppId(app) || !tier.success) return c.json({ error: "Not found." }, 404);
    return c.json(await maintenance.catalog(app, tier.data));
  });
  routes.post("/intents", async (c) => {
    const parsed = target.safeParse(await c.req.json().catch(() => undefined));
    if (!parsed.success) return c.json({ error: "Invalid maintenance target." }, 400);
    return c.json(await maintenance.prepare(parsed.data, c.var.user.id));
  });
  routes.get("/intents/:id", (c) => {
    const id = c.req.param("id");
    const intent = intentIdPattern.test(id) && maintenance.view(id, c.var.user.id);
    return intent ? c.json(intent) : c.json({ error: "Confirmation expired." }, 404);
  });
  routes.post("/intents/:id/execute", async (c) => {
    const id = c.req.param("id");
    const parsed = confirmation.safeParse(await c.req.json().catch(() => undefined));
    if (!parsed.success || !intentIdPattern.test(id)) return c.json({ error: "Confirmation required." }, 400);
    return c.json(await maintenance.execute(id, c.var.user.id));
  });
  routes.post("/intents/:id/cancel", (c) => {
    const id = c.req.param("id");
    if (intentIdPattern.test(id)) maintenance.cancel(id, c.var.user.id);
    return c.body(null, 204);
  });
  return routes;
}
