import { applicationAuth, createAuthCookies } from "@chalmers-choir/auth";
import * as z from "zod";
import { operatorSessionLifetimeMs } from "./auth/github";

/** Compose passes a variable that isn't set as an empty value. */
const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => (value === "" ? undefined : value), schema);

const schema = z.object({
  ENVIRONMENT: optional(z.enum(["development", "test", "staging", "production"]).optional()),
  APP_VERSION: optional(z.string().default("dev")),
  PORT: optional(z.coerce.number().int().min(1).max(65535).default(3000)),
  GITHUB_CLIENT_ID: optional(z.string().trim().min(1).optional()),
  GITHUB_CLIENT_SECRET: optional(z.string().trim().min(1).optional()),
  LOKI_URL: optional(z.url({ protocol: /^https?$/ }).optional()),
});

/** Throws on invalid settings, naming the variable but never its value. */
export function readConfig(env: Record<string, string | undefined>) {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    throw new Error(parsed.error.issues.map(({ path, message }) => `${path.join(".")}: ${message}`).join("; "));
  }
  const values = parsed.data;
  const runtime = { version: values.APP_VERSION, ...(values.ENVIRONMENT && { environment: values.ENVIRONMENT }) };
  const auth = applicationAuth("csk-ops", env, {
    hub: "optional",
    cookies: "required",
    local: { hub: "optional", origin: "http://127.0.0.1:5176", ephemeralCookies: true },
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
  const localSignIn = auth.local && !auth.config && !github && !values.LOKI_URL;
  if (!auth.config && !github && !localSignIn) throw new Error("Configure Hub or GitHub sign-in");
  if (!auth.local && !values.LOKI_URL) throw new Error("Missing LOKI_URL");
  return { auth, github, localSignIn, port: values.PORT, runtime, lokiUrl: values.LOKI_URL };
}
