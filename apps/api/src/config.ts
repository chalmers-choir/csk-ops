import { applicationAuth, createAuthCookies } from "@chalmers-choir/auth";
import { applicationRuntime } from "@chalmers-choir/runtime";
import type { Runtime } from "@csk-ops/shared/overview";
import * as z from "zod";
import { operatorSessionLifetimeMs } from "./auth/github";
import { readDiagnosticsClients } from "./sources/diagnostics";

/** Compose passes a variable that isn't set as an empty value. */
const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => (value === "" ? undefined : value), schema);

const schema = z.object({
  GITHUB_CLIENT_ID: optional(z.string().trim().min(1).optional()),
  GITHUB_CLIENT_SECRET: optional(z.string().trim().min(1).optional()),
  LOKI_URL: optional(z.url({ protocol: /^https?$/ }).optional()),
});

/** Throws on invalid settings, naming the variable but never its value. */
export function readConfig(env: Record<string, string | undefined>) {
  const localOrigin = "http://127.0.0.1:5176";
  const runtime = applicationRuntime("csk-ops", env, { localOrigin });
  // The public response historically omits the environment badge when no local tier is configured.
  const { version, environment } = runtime.public;
  const health = { version, ...(env.ENVIRONMENT && { environment }) } satisfies Runtime;
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    throw new Error(parsed.error.issues.map(({ path, message }) => `${path.join(".")}: ${message}`).join("; "));
  }
  const values = parsed.data;
  const auth = applicationAuth(runtime, env, {
    hub: "optional",
    cookies: "required",
    local: { hub: "optional", ephemeralCookies: true },
  });
  const { GITHUB_CLIENT_ID: clientId, GITHUB_CLIENT_SECRET: clientSecret } = values;
  if (!!clientId !== !!clientSecret)
    throw new Error("Missing " + (clientId ? "GITHUB_CLIENT_SECRET" : "GITHUB_CLIENT_ID"));
  if (clientSecret && clientSecret === env.COOKIE_SECRET)
    throw new Error("COOKIE_SECRET must differ from GITHUB_CLIENT_SECRET");
  if (clientId && !env.COOKIE_SECRET) throw new Error("Missing COOKIE_SECRET");
  const github =
    clientId && clientSecret
      ? {
          clientId,
          clientSecret,
          origin: auth.origin,
          cookies: createAuthCookies({
            repository: "csk-ops",
            origin: auth.origin,
            cookieSecret: env.COOKIE_SECRET!,
            sessionLifetimeMs: operatorSessionLifetimeMs,
          }),
        }
      : undefined;
  const localSignIn =
    runtime.mode !== "deployed" && !!runtime.origin && auth.local && !auth.config && !github && !values.LOKI_URL;
  if (!auth.config && !github && !localSignIn) throw new Error("Configure Hub or GitHub sign-in");
  if (runtime.mode === "deployed" && !values.LOKI_URL) throw new Error("Missing LOKI_URL");
  const diagnosticsClients = readDiagnosticsClients(runtime, env.DIAGNOSTICS_CLIENTS);
  for (const client of Object.values(diagnosticsClients)) {
    if (
      client.clientId === env.OIDC_CLIENT_ID ||
      [env.OIDC_CLIENT_SECRET, env.GITHUB_CLIENT_SECRET, env.COOKIE_SECRET].includes(client.clientSecret)
    )
      throw Error("DIAGNOSTICS_CLIENTS requires separate service credentials");
  }
  return { auth, github, localSignIn, runtime, health, lokiUrl: values.LOKI_URL, diagnosticsClients };
}
