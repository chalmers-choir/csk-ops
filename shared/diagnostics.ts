import * as z from "zod";
import { appIdSchema, environmentSchema } from "./targets";

/** Ops reads only these fixed, app-owned endpoints, never arbitrary remote commands. */
export const diagnosticKinds = ["feature-health", "catalog", "storage", "storage-inventory"] as const;
export type DiagnosticKind = (typeof diagnosticKinds)[number];
export const diagnosticIdSchema = z.enum(["storage", "storage-inventory"]).meta({ id: "DiagnosticId" });
export type DiagnosticId = z.infer<typeof diagnosticIdSchema>;

export const diagnosticRuntimeSchema = z
  .object({
    appId: appIdSchema,
    environment: environmentSchema,
    version: z.string(),
  })
  .meta({ id: "DiagnosticRuntime" });
export type DiagnosticRuntime = z.infer<typeof diagnosticRuntimeSchema>;
export const observedCheckSchema = z
  .object({
    feature: z.string(),
    state: z.enum(["off", "ok", "failed"]),
    checkedAt: z.string(),
    reuseMs: z.number().optional(),
    durationMs: z.number().optional(),
    reason: z.enum(["timeout", "error", "http_4xx"]).optional(),
  })
  .meta({ id: "ObservedCheck" });
export type ObservedCheck = z.infer<typeof observedCheckSchema>;
export const diagnosticDescriptorSchema = z
  .object({
    id: diagnosticIdSchema,
    environments: z.array(environmentSchema),
  })
  .meta({ id: "DiagnosticDescriptor" });
export type DiagnosticDescriptor = z.infer<typeof diagnosticDescriptorSchema>;
export const diagnosticResultSchema = <T extends z.ZodType>(values: T) =>
  z.union([
    z.object({ state: z.enum(["ok", "partial"]), checkedAt: z.string(), values }),
    z.object({ state: z.literal("unavailable"), checkedAt: z.string() }),
  ]);
export type DiagnosticResult<T> = z.infer<ReturnType<typeof diagnosticResultSchema<z.ZodType<T>>>>;

export const storageCountsSchema = z
  .object({
    cutoffMs: z.number(),
    liveCount: z.number(),
    nonLiveCount: z.number(),
    awaitingEligibilityCount: z.number(),
    eligibleCount: z.number(),
    retryDeferredCount: z.number(),
  })
  .meta({ id: "StorageCounts" });
export type StorageCounts = z.infer<typeof storageCountsSchema>;
export const storageInventorySchema = z
  .object({
    inventoryComplete: z.boolean(),
    totalCount: z.number().nullable(),
    totalBytes: z.number().nullable(),
    observedCount: z.number(),
    observedBytes: z.number(),
    observedLiveCount: z.number(),
    observedLiveBytes: z.number(),
    observedNonLiveCount: z.number(),
    observedNonLiveBytes: z.number(),
    observedUnmatchedCount: z.number(),
    observedUnmatchedBytes: z.number(),
    observedUnmanagedCount: z.number(),
    observedUnmanagedBytes: z.number(),
  })
  .meta({ id: "StorageInventory" });
export type StorageInventory = z.infer<typeof storageInventorySchema>;

export const diagnosticValuesSchemas = {
  "feature-health": z.object({ runtime: diagnosticRuntimeSchema, checks: z.array(observedCheckSchema) }),
  catalog: z.object({ runtime: diagnosticRuntimeSchema, diagnostics: z.array(diagnosticDescriptorSchema) }),
  storage: z.object({ runtime: diagnosticRuntimeSchema, result: diagnosticResultSchema(storageCountsSchema) }),
  "storage-inventory": z.object({
    runtime: diagnosticRuntimeSchema,
    result: diagnosticResultSchema(storageInventorySchema),
  }),
};
export type DiagnosticValues = { [K in DiagnosticKind]: z.infer<(typeof diagnosticValuesSchemas)[K]> };

export const diagnosticAnswerSchema = z
  .union([
    z.object({ state: z.enum(["unconfigured", "unavailable"]) }),
    z.object({
      state: z.enum(["fresh", "stale"]),
      fetchedAt: z.string(),
      value: z.union([
        diagnosticValuesSchemas["feature-health"],
        diagnosticValuesSchemas.catalog,
        diagnosticValuesSchemas.storage,
        diagnosticValuesSchemas["storage-inventory"],
      ]),
    }),
  ])
  .meta({ id: "DiagnosticAnswer" });
export type DiagnosticAnswer<K extends DiagnosticKind> =
  | { state: "unconfigured" | "unavailable" }
  | { state: "fresh" | "stale"; fetchedAt: string; value: DiagnosticValues[K] };
