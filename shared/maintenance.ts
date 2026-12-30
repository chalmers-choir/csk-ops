import type { DiagnosticRuntime } from "./diagnostics";
import type { AppId, Environment } from "./targets";

export const commandIdPattern = /^[a-z][a-z0-9-]{0,63}$/;
export const intentIdPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
export const actorIdPattern = /^github:[1-9][0-9]{0,19}$/;

export type MaintenanceCommand = {
  id: string;
  group: string;
  label: string;
  effect: "read" | "write";
  change?: string;
  destructive: boolean;
  environments: Environment[];
  parameters: [];
  metricKeys: string[];
};

export type MaintenanceCatalog = { runtime: DiagnosticRuntime; commands: MaintenanceCommand[] };
export type MaintenanceCatalogAnswer =
  | { state: "available"; catalog: MaintenanceCatalog }
  | { state: "unavailable" | "unconfigured" };

export type MaintenanceTarget = { app: AppId; environment: Environment; expectedVersion: string };

export type MaintenanceIntent = MaintenanceTarget & {
  id: string;
  command: MaintenanceCommand;
  expiresAt: string;
  state: "needs-authorization" | "authorizing" | "ready";
};

export type MaintenanceInput = MaintenanceTarget & { commandId: string };

export type CommandReport = {
  runtime: DiagnosticRuntime;
  commandId: string;
  requestId: string;
  outcome: "succeeded" | "partial" | "failed" | "unknown";
  startedAt: string;
  reportedAt: string;
  values?: Record<string, number | boolean | null>;
};

export type ExecutionAnswer =
  | { state: "reported"; report: CommandReport }
  | { state: "not-sent"; requestId: string; reason: "target-changed" | "grant-unavailable" | "confirmation-expired" }
  | { state: "rejected"; requestId: string; reason: string }
  | { state: "unknown"; requestId: string };

/** A reported or uncertain write may have changed any diagnostic on that target. */
export function mayHaveChangedDiagnostics(command: MaintenanceCommand, answer: ExecutionAnswer) {
  return command.effect === "write" && (answer.state === "reported" || answer.state === "unknown");
}
