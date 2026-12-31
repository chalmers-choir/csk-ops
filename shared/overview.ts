import * as z from "zod";
import { appIdSchema, environmentSchema } from "./targets";

/** What the API answers and the web app shows. The compiler checks both sides. */

export const featureCheckSchema = z
  .object({
    feature: z.string(),
    /** `waiting`: cannot work until chalmerssangkor.se points to the new website. */
    state: z.enum(["ok", "failed", "off", "waiting"]),
    reason: z.string().optional(),
    checkedAt: z.string(),
    /** Original result reuse duration when supplied by the receiving application. */
    reuseMs: z.number().optional(),
    version: z.string().optional(),
  })
  .meta({ id: "FeatureCheck" });
export type FeatureCheck = z.infer<typeof featureCheckSchema>;

/** The latest central observation or an explicit reason why Loki fallback is in use. */
export const featureSourceStateSchema = z
  .enum(["fresh", "unavailable", "stale", "unconfigured", "version_mismatch"])
  .meta({ id: "FeatureSourceState" });
export type FeatureSourceState = z.infer<typeof featureSourceStateSchema>;
export const featureSourceSchema = z
  .object({
    state: featureSourceStateSchema,
    checkedAt: z.string().optional(),
  })
  .meta({ id: "FeatureSource" });
export type FeatureSource = z.infer<typeof featureSourceSchema>;
export const featureReloadSchema = featureSourceSchema.extend({ reused: z.boolean() });
export type FeatureReload = z.infer<typeof featureReloadSchema>;

export const sourceStatusSchema = z.enum(["stale", "unavailable"]).meta({ id: "SourceStatus" });
export type SourceStatus = z.infer<typeof sourceStatusSchema>;

export const environmentStateSchema = z
  .enum(["works", "waiting", "failing", "no-reports", "unknown", "down"])
  .meta({ id: "EnvironmentState" });
export type EnvironmentState = z.infer<typeof environmentStateSchema>;

/** Public DNS/TLS/HTTP evidence; no internal diagnostic connection is used. */
export const publicHealthSchema = z
  .union([
    z.object({
      ok: z.literal(true),
      version: z.string(),
    }),
    z.object({
      ok: z.literal(false),
      status: z.number().optional(),
      version: z.string().optional(),
      reason: z.enum(["dns", "tls", "timeout", "unreachable", "http", "invalid_response"]).optional(),
    }),
  ])
  .meta({ id: "PublicHealth" });
export type PublicHealth = z.infer<typeof publicHealthSchema>;

export const environmentStatusSchema = z
  .object({
    environment: environmentSchema,
    address: z.string(),
    state: environmentStateSchema,
    /** The version observed by a fresh authenticated diagnostic round, or public health. */
    version: z.string().optional(),
    versionFromDiagnostics: z.boolean().optional(),
    publicHealth: publicHealthSchema.optional(),
    /** The most recent log version, not verified by health. */
    versionFromLogs: z.boolean().optional(),
    /** The version csk-infra says should run. */
    wantedVersion: z.string().optional(),
    wantedVersionStatus: sourceStatusSchema.optional(),
    featureSource: featureSourceSchema.optional(),
    featureStatus: z.enum(["unavailable", "previous-version", "not-yet-reported", "partial"]).optional(),
    previousFeatures: z.array(featureCheckSchema).optional(),
    features: z.array(featureCheckSchema),
    /** Errors logged in the last day. Missing when the logs have not answered. */
    errors: z.number().optional(),
    errorsStatus: sourceStatusSchema.optional(),
  })
  .meta({ id: "EnvironmentStatus" });
export type EnvironmentStatus = z.infer<typeof environmentStatusSchema>;

export const releaseSchema = z
  .object({
    version: z.string(),
    publishedAt: z.string(),
    url: z.string(),
  })
  .meta({ id: "Release" });
export type Release = z.infer<typeof releaseSchema>;

export const appStatusSchema = z
  .object({
    id: appIdSchema,
    name: z.string(),
    latestRelease: releaseSchema.optional(),
    latestReleaseStatus: sourceStatusSchema.optional(),
    environments: z.array(environmentStatusSchema),
  })
  .meta({ id: "AppStatus" });
export type AppStatus = z.infer<typeof appStatusSchema>;

/** A pull request in csk-infra that puts a release in an environment. */
export const deploymentSchema = z
  .object({
    app: appIdSchema,
    version: z.string(),
    environment: environmentSchema,
    url: z.string(),
    state: z.enum(["waiting", "checking", "checked", "check-failed", "merged"]),
    at: z.string(),
  })
  .meta({ id: "Deployment" });
export type Deployment = z.infer<typeof deploymentSchema>;

export const sourceNameSchema = z.enum(["logs", "github"]).meta({ id: "SourceName" });
export type SourceName = z.infer<typeof sourceNameSchema>;

export const overviewSchema = z
  .object({
    checkedAt: z.string(),
    /** Sources that did not answer. What they tell may be old or missing. */
    failedSources: z.array(sourceNameSchema),
    apps: z.array(appStatusSchema),
    deployments: z.array(deploymentSchema),
    deploymentsStatus: sourceStatusSchema.optional(),
  })
  .meta({ id: "Overview" });
export type Overview = z.infer<typeof overviewSchema>;

export const operatorToolSchema = z
  .object({
    name: z.string(),
    url: z.string(),
    description: z.string(),
    onDemand: z.literal(true).optional(),
  })
  .meta({ id: "OperatorTool" });
export type OperatorTool = z.infer<typeof operatorToolSchema>;
export const sessionSchema = z
  .union([
    z.object({
      name: z.string().nullable(),
      role: z.literal("viewer"),
    }),
    z.object({
      name: z.string(),
      role: z.literal("operator"),
      tools: z.array(operatorToolSchema),
    }),
  ])
  .meta({ id: "Session" });
export type Session = z.infer<typeof sessionSchema>;
export const signInProvidersSchema = z
  .object({
    hub: z.boolean(),
    github: z.boolean(),
    local: z.boolean(),
  })
  .meta({ id: "SignInProviders" });
export type SignInProviders = z.infer<typeof signInProvidersSchema>;

export const runtimeSchema = z
  .object({
    version: z.string(),
    environment: z.string().optional(),
  })
  .meta({ id: "Runtime" });
export type Runtime = z.infer<typeof runtimeSchema>;
