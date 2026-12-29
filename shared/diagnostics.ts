import type { AppId, Environment } from "./targets";

/** Ops reads only these fixed, app-owned endpoints, never arbitrary remote commands. */
export const diagnosticKinds = ["feature-health", "catalog", "storage", "storage-inventory"] as const;
export type DiagnosticKind = (typeof diagnosticKinds)[number];
export type DiagnosticId = "storage" | "storage-inventory";

export type DiagnosticRuntime = { appId: AppId; environment: Environment; version: string };
export type ObservedCheck = {
  feature: string;
  state: "off" | "ok" | "failed";
  checkedAt: string;
  /** Milliseconds this particular result may be reused; absent on legacy receivers. */
  reuseMs?: number;
  durationMs?: number;
  reason?: "timeout" | "error" | "http_4xx";
};
export type DiagnosticDescriptor = { id: DiagnosticId; environments: Environment[] };
export type DiagnosticResult<T> =
  | { state: "ok" | "partial"; checkedAt: string; values: T }
  | { state: "unavailable"; checkedAt: string };

export type StorageCounts = {
  cutoffMs: number;
  liveCount: number;
  nonLiveCount: number;
  awaitingEligibilityCount: number;
  eligibleCount: number;
  retryDeferredCount: number;
};
export type StorageInventory = {
  inventoryComplete: boolean;
  totalCount: number | null;
  totalBytes: number | null;
  observedCount: number;
  observedBytes: number;
  observedLiveCount: number;
  observedLiveBytes: number;
  observedNonLiveCount: number;
  observedNonLiveBytes: number;
  observedUnmatchedCount: number;
  observedUnmatchedBytes: number;
  observedUnmanagedCount: number;
  observedUnmanagedBytes: number;
};

export type DiagnosticValues = {
  "feature-health": { runtime: DiagnosticRuntime; checks: ObservedCheck[] };
  catalog: { runtime: DiagnosticRuntime; diagnostics: DiagnosticDescriptor[] };
  storage: { runtime: DiagnosticRuntime; result: DiagnosticResult<StorageCounts> };
  "storage-inventory": { runtime: DiagnosticRuntime; result: DiagnosticResult<StorageInventory> };
};

export type DiagnosticAnswer<K extends DiagnosticKind> =
  | { state: "unconfigured" | "unavailable" }
  | { state: "fresh" | "stale"; fetchedAt: string; value: DiagnosticValues[K] };
