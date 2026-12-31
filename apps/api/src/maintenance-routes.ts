import { intentIdPattern } from "@csk-ops/shared/maintenance";
import { OpenAPIHono } from "@hono/zod-openapi";
import { bodyLimit } from "hono/body-limit";
import type { AccessEnv } from "./auth/access";
import {
  cancelRoute,
  catalogRoute,
  executeRoute,
  intentRoute,
  maintenanceConfirmation,
  maintenanceTargetInput,
  prepareRoute,
} from "./contracts";
import type { Maintenance } from "./maintenance";

/** Mounted only after session and operator checks. A browser write must have the exact configured origin. */
export function maintenanceRoutes(maintenance: Maintenance, origin: string | undefined) {
  const routes = new OpenAPIHono<AccessEnv>();
  routes.use(bodyLimit({ maxSize: 2048 }));
  routes.use(async (c, next) => {
    if (c.req.method === "POST" && (!origin || c.req.header("origin") !== origin))
      return c.json({ error: "Request origin not allowed." }, 403);
    await next();
  });
  // Keep the existing refusal statuses and raw JSON parsing; register the same path in OpenAPI.
  routes.openapi(
    catalogRoute,
    async (c) => {
      const { app, environment } = c.req.valid("param");
      return c.json(await maintenance.catalog(app, environment), 200);
    },
    (result, c) => {
      if (!result.success) return c.json({ error: "Not found." }, 404);
    },
  );
  routes.openAPIRegistry.registerPath(prepareRoute);
  routes.post(prepareRoute.getRoutingPath(), async (c) => {
    const parsed = maintenanceTargetInput.safeParse(await c.req.json().catch(() => undefined));
    if (!parsed.success) return c.json({ error: "Invalid maintenance target." }, 400);
    return c.json(await maintenance.prepare(parsed.data, c.var.user.id));
  });
  routes.openapi(intentRoute, (c) => {
    const id = c.req.valid("param").id;
    const intent = intentIdPattern.test(id) && maintenance.view(id, c.var.user.id);
    return intent ? c.json(intent, 200) : c.json({ error: "Confirmation expired." }, 404);
  });
  routes.openAPIRegistry.registerPath(executeRoute);
  routes.post(executeRoute.getRoutingPath(), async (c) => {
    const id = c.req.param("id");
    const parsed = maintenanceConfirmation.safeParse(await c.req.json().catch(() => undefined));
    if (!parsed.success || !intentIdPattern.test(id)) return c.json({ error: "Confirmation required." }, 400);
    return c.json(await maintenance.execute(id, c.var.user.id));
  });
  routes.openAPIRegistry.registerPath(cancelRoute);
  routes.post(cancelRoute.getRoutingPath(), (c) => {
    const id = c.req.param("id");
    if (intentIdPattern.test(id)) maintenance.cancel(id, c.var.user.id);
    return c.body(null, 204);
  });
  return routes;
}
