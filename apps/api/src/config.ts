import { readHubConfig } from "@chalmers-choir/auth";
import * as z from "zod";

/** Compose passes a variable that isn't set as an empty value. */
const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => (value === "" ? undefined : value), schema);

const secret = z.string().min(32, "must be at least 32 characters");
const origin = z.url({ protocol: /^https?$/ }).refine((value) => new URL(value).origin === value, "must be an origin");

const schema = z.object({
  ENVIRONMENT: optional(z.enum(["development", "test", "preview", "staging", "production"]).optional()),
  APP_VERSION: optional(z.string().default("dev")),
  PORT: optional(z.coerce.number().int().min(1).max(65535).default(3000)),
  APP_ORIGIN: optional(origin.optional()),
  OIDC_ISSUER: optional(z.url({ protocol: /^https$/ }).optional()),
  OIDC_CLIENT_ID: optional(z.string().optional()),
  OIDC_CLIENT_SECRET: optional(z.string().optional()),
  COOKIE_SECRET: optional(secret.optional()),
  LOKI_URL: optional(z.url({ protocol: /^https?$/ }).optional()),
});

/** Throws on invalid settings, naming the variable but never its value. */
export function readConfig(env: Record<string, string | undefined>) {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    throw new Error(parsed.error.issues.map(({ path, message }) => `${path.join(".")}: ${message}`).join("; "));
  }
  const values = parsed.data;
  if (values.COOKIE_SECRET && values.COOKIE_SECRET === values.OIDC_CLIENT_SECRET)
    throw new Error("COOKIE_SECRET: use a separate random secret, not OIDC_CLIENT_SECRET");
  const runtime = { version: values.APP_VERSION, ...(values.ENVIRONMENT && { environment: values.ENVIRONMENT }) };

  // Only a developer's computer. Shared environments run with NODE_ENV=production, whatever ENVIRONMENT says.
  if (env.NODE_ENV === "development") {
    return {
      local: true as const,
      port: values.PORT,
      runtime,
      lokiUrl: values.LOKI_URL,
      cookieSecret: values.COOKIE_SECRET ?? crypto.randomUUID(),
    };
  }

  const required = [
    "APP_ORIGIN",
    "OIDC_ISSUER",
    "OIDC_CLIENT_ID",
    "OIDC_CLIENT_SECRET",
    "COOKIE_SECRET",
    "LOKI_URL",
  ] as const;
  const missing = required.filter((name) => !values[name]);
  if (missing.length) throw new Error(`Missing ${missing.join(", ")}`);
  if (!values.APP_ORIGIN!.startsWith("https://")) throw new Error("APP_ORIGIN: must use https");
  const hub = readHubConfig(env);
  if (!hub) throw new Error("Incomplete Hub sign-in configuration");
  return {
    local: false as const,
    port: values.PORT,
    runtime,
    lokiUrl: values.LOKI_URL!,
    cookieSecret: values.COOKIE_SECRET!,
    hub,
  };
}
