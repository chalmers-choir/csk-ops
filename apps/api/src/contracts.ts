import { diagnosticAnswerSchema, diagnosticKinds } from "@csk-ops/shared/diagnostics";
import {
  commandIdPattern,
  executionAnswerSchema,
  maintenanceInputSchema,
  maintenanceCatalogAnswerSchema,
  maintenanceIntentSchema,
} from "@csk-ops/shared/maintenance";
import {
  featureReloadSchema,
  overviewSchema,
  runtimeSchema,
  sessionSchema,
  signInProvidersSchema,
} from "@csk-ops/shared/overview";
import { appIdSchema, environmentSchema } from "@csk-ops/shared/targets";
import { createRoute, z } from "@hono/zod-openapi";
import { versionSchema } from "./sources/diagnostics";

const json = <T extends z.ZodType>(schema: T, description = "Success") => ({
  description,
  content: { "application/json": { schema } },
});
const problem = z.object({ error: z.string() }).meta({ id: "OpsProblem" });
const unauthenticated = { 401: json(problem, "Sign in required"), 500: json(problem, "Unavailable") };
const forbidden = {
  403: {
    description: "Forbidden",
    content: {
      "application/json": { schema: problem },
      "text/plain": { schema: z.string() },
    },
  },
};
const operator = { ...unauthenticated, ...forbidden };
const notFound = { 404: json(problem, "Not found") };
const writeErrors = { ...operator, 413: { description: "Request too large" } };
const targetParams = z.object({ app: appIdSchema, environment: environmentSchema });
const intentParams = z.object({ id: z.string() });
const empty = { content: { "application/json": { schema: z.object({}) } } };
const noContent = { 204: { description: "No content" } };
const viewerSecurity = [{ session: [] }];
const redirect = {
  303: {
    description: "Continue sign-in or return to Ops",
    headers: { Location: { schema: { type: "string" as const } } },
  },
};
const returnToQuery = z.object({ returnTo: z.string().optional() });
const callbackQuery = z.object({
  code: z.string().optional(),
  state: z.string().optional(),
  error: z.string().optional(),
});

export const healthRoute = createRoute({
  method: "get",
  path: "/health",
  operationId: "getHealth",
  responses: { 200: json(runtimeSchema.extend({ status: z.literal("ok") })) },
});
export const providersRoute = createRoute({
  method: "get",
  path: "/providers",
  operationId: "getSignInProviders",
  responses: { 200: json(signInProvidersSchema) },
});
export const signInRoute = createRoute({
  method: "get",
  path: "/sign-in",
  operationId: "signIn",
  request: { query: returnToQuery },
  responses: redirect,
});
export const githubSignInRoute = createRoute({
  method: "get",
  path: "/github/sign-in",
  operationId: "githubSignIn",
  request: { query: returnToQuery },
  responses: redirect,
});
export const githubMaintenanceRoute = createRoute({
  method: "get",
  path: "/github/maintenance",
  operationId: "githubMaintenance",
  security: viewerSecurity,
  request: { query: z.object({ intentId: z.string().optional() }) },
  responses: redirect,
});
export const callbackRoute = createRoute({
  method: "get",
  path: "/callback",
  operationId: "hubCallback",
  request: { query: callbackQuery },
  responses: redirect,
});
export const githubCallbackRoute = createRoute({
  method: "get",
  path: "/github/callback",
  operationId: "githubCallback",
  request: { query: callbackQuery },
  responses: redirect,
});
export const signOutRoute = createRoute({
  method: "post",
  path: "/sign-out",
  operationId: "signOut",
  responses: { ...noContent, ...forbidden },
});
export const sessionRoute = createRoute({
  method: "get",
  path: "/session",
  operationId: "getSession",
  security: viewerSecurity,
  responses: { 200: json(sessionSchema), ...unauthenticated },
});
export const overviewRoute = createRoute({
  method: "get",
  path: "/overview",
  operationId: "getOverview",
  security: viewerSecurity,
  responses: { 200: json(overviewSchema), ...unauthenticated },
});
export const diagnosticsRoute = createRoute({
  method: "get",
  path: "/diagnostics/{app}/{environment}/{kind}",
  operationId: "getDiagnostics",
  description: "Requires a GitHub operator session.",
  security: viewerSecurity,
  request: { params: targetParams.extend({ kind: z.enum(diagnosticKinds) }) },
  responses: { 200: json(diagnosticAnswerSchema), ...operator, ...notFound },
});
export const reloadRoute = createRoute({
  method: "post",
  path: "/diagnostics/{app}/{environment}/feature-health/reload",
  operationId: "reloadFeatures",
  description: "Requires a GitHub operator session.",
  security: viewerSecurity,
  request: { params: targetParams, body: empty },
  responses: { 200: json(featureReloadSchema), ...writeErrors, ...notFound, 503: json(problem, "Reload unavailable") },
});
export const catalogRoute = createRoute({
  method: "get",
  path: "/catalog/{app}/{environment}",
  operationId: "getMaintenanceCatalog",
  description: "Requires a GitHub operator session.",
  security: viewerSecurity,
  request: { params: targetParams },
  responses: { 200: json(maintenanceCatalogAnswerSchema), ...operator, ...notFound },
});
export const intentRoute = createRoute({
  method: "get",
  path: "/intents/{id}",
  operationId: "getMaintenanceIntent",
  description: "Requires a GitHub operator session.",
  security: viewerSecurity,
  request: { params: intentParams },
  responses: { 200: json(maintenanceIntentSchema), ...operator, ...notFound },
});
export const cancelRoute = createRoute({
  method: "post",
  path: "/intents/{id}/cancel",
  operationId: "cancelMaintenance",
  description: "Requires a GitHub operator session.",
  security: viewerSecurity,
  request: { params: intentParams, body: empty },
  responses: { ...noContent, ...writeErrors },
});

export const maintenanceTargetInput = z.strictObject({
  ...maintenanceInputSchema.shape,
  expectedVersion: versionSchema,
  commandId: z.string().regex(commandIdPattern),
});
export const maintenanceConfirmation = z.strictObject({ confirm: z.literal(true) });

export const prepareRoute = createRoute({
  method: "post",
  path: "/intents",
  operationId: "prepareMaintenance",
  description: "Requires a GitHub operator session.",
  security: viewerSecurity,
  request: { body: { ...json(maintenanceTargetInput), required: true } },
  responses: {
    200: json(maintenanceIntentSchema),
    ...writeErrors,
    400: json(problem, "Invalid maintenance target"),
    409: json(problem, "Target changed"),
    503: json(problem, "Unavailable"),
  },
});
export const executeRoute = createRoute({
  method: "post",
  path: "/intents/{id}/execute",
  operationId: "executeMaintenance",
  description: "Requires a GitHub operator session.",
  security: viewerSecurity,
  request: { params: intentParams, body: { ...json(maintenanceConfirmation), required: true } },
  responses: {
    200: json(executionAnswerSchema),
    ...writeErrors,
    ...notFound,
    400: json(problem, "Confirmation required"),
    409: json(problem, "Target changed"),
    503: json(problem, "Unavailable"),
  },
});
