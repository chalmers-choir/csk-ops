import type { DiagnosticAnswer, DiagnosticKind } from "@csk-ops/shared/diagnostics";
import type { Overview, Runtime, Session, SignInProviders } from "@csk-ops/shared/overview";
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
