import type { Overview, Runtime, Session } from "@csk-ops/shared/overview";
import { queryOptions } from "@tanstack/react-query";

/** The session is missing or has ended. */
export class SignedOut extends Error {}

async function get<T>(path: string): Promise<T> {
  const response = await fetch(`/api${path}`);
  if (response.status === 401) throw new SignedOut();
  if (!response.ok) throw new Error(`${path} answered ${response.status}`);
  return response.json() as Promise<T>;
}

const retry = (count: number, error: Error) => !(error instanceof SignedOut) && count < 2;

export const sessionQuery = queryOptions({ queryKey: ["session"], queryFn: () => get<Session>("/session"), retry });

export const overviewQuery = queryOptions({
  queryKey: ["overview"],
  queryFn: () => get<Overview>("/overview"),
  refetchInterval: 30_000,
  retry,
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
