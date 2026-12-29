import { applicationAuth } from "@chalmers-choir/auth";
import * as z from "zod";

/** Compose passes a variable that isn't set as an empty value. */
const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => (value === "" ? undefined : value), schema);

const schema = z.object({
  ENVIRONMENT: optional(z.enum(["development", "test", "preview", "staging", "production"]).optional()),
  APP_VERSION: optional(z.string().default("dev")),
  PORT: optional(z.coerce.number().int().min(1).max(65535).default(3000)),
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
    hub: "required",
    cookies: "required",
    local: { hub: "optional", origin: "http://127.0.0.1:5176", ephemeralCookies: true },
  });
  if (!auth.local && !values.LOKI_URL) throw new Error("Missing LOKI_URL");
  return { auth, port: values.PORT, runtime, lokiUrl: values.LOKI_URL };
}
