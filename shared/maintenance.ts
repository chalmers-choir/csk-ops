import * as z from "zod";
import { diagnosticRuntimeSchema } from "./diagnostics";
import { appIdSchema, environmentSchema } from "./targets";

export const commandIdPattern = /^[a-z][a-z0-9-]{0,63}$/;
export const intentIdPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
export const actorIdPattern = /^github:[1-9][0-9]{0,19}$/;

export const maintenanceCommandSchema = z
  .object({
    id: z.string(),
    group: z.string(),
    label: z.string(),
    effect: z.enum(["read", "write"]),
    change: z.string().optional(),
    destructive: z.boolean(),
    environments: z.array(environmentSchema),
    parameters: z.tuple([]),
    metricKeys: z.array(z.string()),
  })
  .meta({ id: "MaintenanceCommand" });
export type MaintenanceCommand = z.infer<typeof maintenanceCommandSchema>;

export const maintenanceCatalogSchema = z
  .object({
    runtime: diagnosticRuntimeSchema,
    commands: z.array(maintenanceCommandSchema),
  })
  .meta({ id: "MaintenanceCatalog" });
export type MaintenanceCatalog = z.infer<typeof maintenanceCatalogSchema>;
export const maintenanceCatalogAnswerSchema = z
  .union([
    z.object({
      state: z.literal("available"),
      catalog: maintenanceCatalogSchema,
    }),
    z.object({
      state: z.enum(["unavailable", "unconfigured"]),
    }),
  ])
  .meta({ id: "MaintenanceCatalogAnswer" });
export type MaintenanceCatalogAnswer = z.infer<typeof maintenanceCatalogAnswerSchema>;

export const maintenanceTargetSchema = z
  .object({
    app: appIdSchema,
    environment: environmentSchema,
    expectedVersion: z.string(),
  })
  .meta({ id: "MaintenanceTarget" });
export type MaintenanceTarget = z.infer<typeof maintenanceTargetSchema>;

export const maintenanceIntentSchema = maintenanceTargetSchema
  .extend({
    id: z.string(),
    command: maintenanceCommandSchema,
    expiresAt: z.string(),
    state: z.enum(["needs-authorization", "authorizing", "ready"]),
  })
  .meta({ id: "MaintenanceIntent" });
export type MaintenanceIntent = z.infer<typeof maintenanceIntentSchema>;

export const maintenanceInputSchema = maintenanceTargetSchema
  .extend({ commandId: z.string() })
  .meta({ id: "MaintenanceInput" });
export type MaintenanceInput = z.infer<typeof maintenanceInputSchema>;

export const commandReportSchema = z
  .object({
    runtime: diagnosticRuntimeSchema,
    commandId: z.string(),
    requestId: z.string(),
    outcome: z.enum(["succeeded", "partial", "failed", "unknown"]),
    startedAt: z.string(),
    reportedAt: z.string(),
    values: z.record(z.string(), z.union([z.number(), z.boolean(), z.literal(null)])).optional(),
  })
  .meta({ id: "CommandReport" });
export type CommandReport = z.infer<typeof commandReportSchema>;

export const executionAnswerSchema = z
  .union([
    z.object({
      state: z.literal("reported"),
      report: commandReportSchema,
    }),
    z.object({
      state: z.literal("not-sent"),
      requestId: z.string(),
      reason: z.enum(["target-changed", "grant-unavailable", "confirmation-expired"]),
    }),
    z.object({
      state: z.literal("rejected"),
      requestId: z.string(),
      reason: z.string(),
    }),
    z.object({
      state: z.literal("unknown"),
      requestId: z.string(),
    }),
  ])
  .meta({ id: "ExecutionAnswer" });
export type ExecutionAnswer = z.infer<typeof executionAnswerSchema>;

/** A reported or uncertain write may have changed any diagnostic on that target. */
export function mayHaveChangedDiagnostics(command: MaintenanceCommand, answer: ExecutionAnswer) {
  return command.effect === "write" && (answer.state === "reported" || answer.state === "unknown");
}
