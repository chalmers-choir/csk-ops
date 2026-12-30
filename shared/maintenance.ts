import type { DiagnosticRuntime } from "./diagnostics";
import type { AppId, Environment } from "./targets";

export const storageCleanupCommand = "storage-cleanup" as const;
export const intentIdPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
export const actorIdPattern = /^github:[1-9][0-9]{0,19}$/;

export type MaintenanceCommand = {
  id: typeof storageCleanupCommand;
  group: string;
  label: string;
  effect: "write";
  change: string;
  destructive: true;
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

export type MaintenanceInput = MaintenanceTarget & { commandId: typeof storageCleanupCommand };

export type CommandReport = {
  runtime: DiagnosticRuntime;
  commandId: typeof storageCleanupCommand;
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
