import { createApp } from "../../apps/api/src/app";
import { createAccess } from "../../apps/api/src/auth/access";
import { readConfig } from "../../apps/api/src/config";
import { sampleOverview } from "../../apps/api/src/sample";

const { auth, localSignIn, health } = readConfig({
  NODE_ENV: "development",
  APP_ORIGIN: "http://127.0.0.1:4180",
  APP_VERSION: "test",
});

const app = createApp({
  // The loopback fixture deliberately renders a staging badge without configuring a hosted origin.
  runtime: { ...health, environment: "staging" },
  origin: "http://127.0.0.1:4180",
  access: createAccess({ hub: undefined, cookies: auth.cookies, localSignIn }),
  readOverview: async () => sampleOverview(),
  webRoot: "./apps/web/dist",
});
Bun.serve({ hostname: "127.0.0.1", port: 4180, fetch: app.fetch });
