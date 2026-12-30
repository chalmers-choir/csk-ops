import type { PublicHealth } from "@csk-ops/shared/overview";
import { addressOf, type AppId, type Environment } from "@csk-ops/shared/targets";
import * as z from "zod";

export type Health = PublicHealth;

const body = z.object({
  status: z.string(),
  version: z.string().regex(/^[a-zA-Z0-9._+-]{1,128}$/),
  environment: z.string(),
  appId: z.string().optional(),
});

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/**
 * Checks the public URL through ordinary DNS and TLS, independently of diagnostic transport.
 * Asks a second time if nothing answered so a single lost request does not show the app as down.
 */
export async function readHealth(app: AppId, environment: Environment, fetcher: Fetch = fetch): Promise<Health> {
  const health = await askHealth(app, environment, fetcher);
  return health.ok || health.status ? health : askHealth(app, environment, fetcher);
}

function failureReason(error: unknown): NonNullable<Extract<Health, { ok: false }>["reason"]> {
  if (!(error instanceof Error)) return "unreachable";
  if (error.name === "TimeoutError" || error.name === "AbortError") return "timeout";
  const cause = error.cause ?? error;
  const code = typeof cause === "object" && cause && "code" in cause ? String(cause.code) : "";
  if (/^(?:DNS_|EAI_|ENOTFOUND)/.test(code)) return "dns";
  if (/^(?:ERR_TLS_|ERR_SSL_|CERT_|UNABLE_TO_|SELF_SIGNED_|DEPTH_ZERO_)/.test(code)) return "tls";
  return "unreachable";
}

async function askHealth(app: AppId, environment: Environment, fetcher: Fetch): Promise<Health> {
  try {
    const path = "/api/health" + (app === "chalmers-sangkor" ? "/" : "");
    const response = await fetcher(addressOf(app, environment) + path, {
      signal: AbortSignal.timeout(5000),
      redirect: "manual",
    });
    const parsed = body.safeParse(await response.json().catch(() => undefined));
    const target =
      parsed.data?.environment === environment && (!parsed.data.appId || parsed.data.appId === app)
        ? parsed.data
        : undefined;
    if (response.ok && target?.status === "ok") return { ok: true, version: target.version };
    return {
      ok: false,
      status: response.status,
      version: target?.version,
      reason: response.ok ? "invalid_response" : "http",
    };
  } catch (error) {
    return { ok: false, reason: failureReason(error) };
  }
}
