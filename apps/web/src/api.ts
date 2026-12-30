import type { DiagnosticAnswer, DiagnosticKind } from "@csk-ops/shared/diagnostics";
import type {
  ExecutionAnswer,
  MaintenanceCatalogAnswer,
  MaintenanceInput,
  MaintenanceIntent,
} from "@csk-ops/shared/maintenance";
import type { FeatureReload, Overview, Runtime, Session, SignInProviders } from "@csk-ops/shared/overview";
import type { AppId, Environment } from "@csk-ops/shared/targets";
import { queryOptions } from "@tanstack/react-query";

/** The session is missing or has ended. */
export class SignedOut extends Error {}

async function get<T>(path: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(`/api${path}`, { signal });
  if (response.status === 401) throw new SignedOut();
  if (!response.ok) throw new Error(`${path} answered ${response.status}`);
  return response.json() as Promise<T>;
}

const retry = (count: number, error: Error) => !(error instanceof SignedOut) && count < 2;

export const sessionQuery = queryOptions({ queryKey: ["session"], queryFn: () => get<Session>("/session"), retry });

export const overviewQuery = queryOptions({
  queryKey: ["overview"],
  queryFn: () => get<Overview>("/overview"),
  staleTime: 20_000,
  refetchInterval: 30_000,
  retry,
});

export const providersQuery = queryOptions({
  queryKey: ["sign-in-providers"],
  queryFn: () => get<SignInProviders>("/auth/providers"),
});

export const runtimeQuery = queryOptions({
  queryKey: ["runtime"],
  queryFn: () => get<Runtime>("/health"),
  staleTime: Infinity,
});

export async function signOut() {
  await fetch("/api/auth/sign-out", { method: "POST" });
  window.location.assign("/");
}

export function diagnosticsQuery<K extends DiagnosticKind>(app: AppId, environment: Environment, kind: K) {
  return queryOptions({
    queryKey: ["diagnostics", app, environment, kind],
    queryFn: ({ signal }) => get<DiagnosticAnswer<K>>(`/diagnostics/${app}/${environment}/${kind}`, signal),
    retry: false,
    staleTime: kind === "catalog" ? 300_000 : kind === "storage-inventory" ? 60_000 : 30_000,
  });
}

/** Prefetch only descriptors. Confirmation and execution are never React Query reads or retried. */
export function maintenanceCatalogQuery(app: AppId, environment: Environment, version?: string) {
  return queryOptions({
    queryKey: ["maintenance-catalog", app, environment, version],
    queryFn: ({ signal }) => get<MaintenanceCatalogAnswer>(`/maintenance/catalog/${app}/${environment}`, signal),
    retry: false,
    staleTime: 300_000,
  });
}

export function maintenanceIntentQuery(id: string) {
  return queryOptions({
    queryKey: ["maintenance-intent", id],
    queryFn: ({ signal }) => get<MaintenanceIntent>(`/maintenance/intents/${id}`, signal),
    retry: false,
    staleTime: 0,
  });
}

async function post<T>(path: string, body: unknown): Promise<T> {
  const response = await fetch(`/api${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (response.status === 401) throw new SignedOut();
  if (!response.ok) {
    const problem: unknown = await response.json().catch(() => undefined);
    const message =
      problem &&
      typeof problem === "object" &&
      "error" in problem &&
      typeof problem.error === "string" &&
      problem.error.length <= 160
        ? problem.error
        : "Request refused or unavailable.";
    throw new Error(message);
  }
  return response.status === 204 ? (undefined as T) : (response.json() as Promise<T>);
}

export const prepareMaintenance = (input: MaintenanceInput) => post<MaintenanceIntent>("/maintenance/intents", input);
export const executeMaintenance = (id: string) =>
  post<ExecutionAnswer>(`/maintenance/intents/${id}/execute`, { confirm: true });
export const cancelMaintenance = (id: string) => post<void>(`/maintenance/intents/${id}/cancel`, {});

export const reloadFeatures = (app: AppId, environment: Environment) =>
  post<FeatureReload>(`/diagnostics/${app}/${environment}/feature-health/reload`, {});
