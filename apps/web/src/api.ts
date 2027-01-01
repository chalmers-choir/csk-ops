import type { DiagnosticAnswer, DiagnosticKind } from "@csk-ops/shared/diagnostics";
import {
  maintenanceCatalogAnswerSchema,
  maintenanceIntentSchema,
  type MaintenanceInput,
} from "@csk-ops/shared/maintenance";
import type { AppId, Environment } from "@csk-ops/shared/targets";
import { queryOptions } from "@tanstack/react-query";
import { client } from "./api/generated/client.gen";
import * as api from "./api/generated/sdk.gen";

client.setConfig({ baseUrl: window.location.origin, credentials: "same-origin" });

/** The session is missing or has ended. */
export class SignedOut extends Error {}

/** Ordinary HTTP refusals are rendered by the caller rather than reported as browser exceptions. */
class RequestFailed extends Error {}

type Result<T> = Promise<{ data?: T; error?: unknown; request?: Request; response?: Response }>;

async function get<T>(result: Result<T>): Promise<T> {
  const { data, error, request, response } = await result;
  if (!response || (response.ok && error !== undefined)) throw error;
  if (response.status === 401) throw new SignedOut();
  if (!response.ok)
    throw new RequestFailed(
      `${new URL(response.url || request?.url || window.location.href).pathname.slice(4)} answered ${response.status}`,
    );
  if (data === undefined) throw new Error("Missing API response.");
  return data;
}

const retry = (count: number, error: Error) => !(error instanceof SignedOut) && count < 2;

export const sessionQuery = queryOptions({ queryKey: ["session"], queryFn: () => get(api.getSession()), retry });

export const overviewQuery = queryOptions({
  queryKey: ["overview"],
  queryFn: () => get(api.getOverview()),
  staleTime: 20_000,
  refetchInterval: 30_000,
  retry,
});

export const providersQuery = queryOptions({
  queryKey: ["sign-in-providers"],
  queryFn: () => get(api.getSignInProviders()),
  staleTime: 60_000,
});

export const runtimeQuery = queryOptions({
  queryKey: ["runtime"],
  queryFn: () => get(api.getHealth()),
  staleTime: Infinity,
});

export async function signOut() {
  const { response, error } = await api.signOut();
  if (!response) throw error;
  window.location.assign("/");
}

export function diagnosticsQuery<K extends DiagnosticKind>(app: AppId, environment: Environment, kind: K) {
  return queryOptions({
    queryKey: ["diagnostics", app, environment, kind],
    // The route returns the result corresponding to its kind parameter.
    queryFn: ({ signal }) =>
      get(api.getDiagnostics({ path: { app, environment, kind }, signal })) as Promise<DiagnosticAnswer<K>>,
    retry: false,
    staleTime: kind === "catalog" ? 300_000 : kind === "storage-inventory" ? 60_000 : 30_000,
  });
}

/** Prefetch only descriptors. Confirmation and execution are never React Query reads or retried.
 * The SDK represents the empty maintenance parameters tuple as an unknown array; parse it with the shared schema.
 */
export function maintenanceCatalogQuery(app: AppId, environment: Environment, version?: string) {
  return queryOptions({
    queryKey: ["maintenance-catalog", app, environment, version],
    queryFn: async ({ signal }) =>
      maintenanceCatalogAnswerSchema.parse(
        await get(api.getMaintenanceCatalog({ path: { app, environment }, signal })),
      ),
    retry: false,
    staleTime: 300_000,
  });
}

export function maintenanceIntentQuery(id: string) {
  return queryOptions({
    queryKey: ["maintenance-intent", id],
    queryFn: async ({ signal }) =>
      maintenanceIntentSchema.parse(await get(api.getMaintenanceIntent({ path: { id }, signal }))),
    retry: false,
    staleTime: 0,
  });
}

async function post<T>(result: Result<T>): Promise<T> {
  const { data, error, response } = await result;
  if (!response || (response.ok && error !== undefined)) throw error;
  if (response.status === 401) throw new SignedOut();
  if (!response.ok) {
    const message =
      error &&
      typeof error === "object" &&
      "error" in error &&
      typeof error.error === "string" &&
      error.error.length <= 160
        ? error.error
        : "Request refused or unavailable.";
    throw new RequestFailed(message);
  }
  return data!;
}

export const prepareMaintenance = async (input: MaintenanceInput) =>
  maintenanceIntentSchema.parse(await post(api.prepareMaintenance({ body: input })));
export const executeMaintenance = (id: string) =>
  post(api.executeMaintenance({ path: { id }, body: { confirm: true } }));
export const cancelMaintenance = async (id: string) => {
  await post(api.cancelMaintenance({ path: { id }, body: {} }));
};

export const reloadFeatures = (app: AppId, environment: Environment) =>
  post(api.reloadFeatures({ path: { app, environment }, body: {} }));
