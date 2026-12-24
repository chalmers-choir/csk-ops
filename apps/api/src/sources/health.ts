import { addressOf, type AppId, type Environment } from "@csk-ops/shared/targets";
import * as z from "zod";

/** `status` is missing when the address didn't answer at all. */
export type Health = { ok: true; version: string } | { ok: false; status?: number; version?: string };

const body = z.object({ status: z.string(), version: z.string() });

/**
 * Asks the app's own `/api/health`, through its public address, as a visitor would reach it. Asks a second time if
 * nothing answered, so that one lost request doesn't show an app as down.
 */
export async function readHealth(app: AppId, environment: Environment): Promise<Health> {
  const health = await askHealth(app, environment);
  return health.ok || health.status ? health : askHealth(app, environment);
}

async function askHealth(app: AppId, environment: Environment): Promise<Health> {
  try {
    const response = await fetch(`${addressOf(app, environment)}/api/health`, { signal: AbortSignal.timeout(5000) });
    const parsed = body.safeParse(await response.json().catch(() => undefined));
    if (response.ok && parsed.data?.status === "ok") return { ok: true, version: parsed.data.version };
    return { ok: false, status: response.status, version: parsed.data?.version };
  } catch {
    return { ok: false };
  }
}
