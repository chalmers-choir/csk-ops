import { createAuthCookies } from "@chalmers-choir/auth";
import { createApp } from "../src/app";
import { createAccess } from "../src/auth/access";
import type { Maintenance } from "../src/maintenance";

async function metadataOnly(): Promise<never> {
  throw new Error("The OpenAPI exporter only reads route metadata");
}
const app = createApp({
  runtime: { version: "0.0.0" },
  access: createAccess({
    hub: undefined,
    localSignIn: true,
    cookies: createAuthCookies({
      cookieSecret: "metadata-only-not-a-runtime-secret",
      origin: new URL("http://localhost"),
      repository: "csk-ops",
    }),
  }),
  readOverview: metadataOnly,
  maintenance: {} as Maintenance,
});
app.openAPIRegistry.registerComponent("securitySchemes", "session", {
  type: "apiKey",
  in: "cookie",
  name: "__Host-csk-ops_session",
  description: "HttpOnly signed session cookie; loopback development omits the __Host- prefix.",
});
const document = app.getOpenAPI31Document({ openapi: "3.1.0", info: { title: "CSK Ops API", version: "1.0.0" } });
await Bun.write(new URL("../../../contracts/openapi.json", import.meta.url), JSON.stringify(document, null, 2) + "\n");
