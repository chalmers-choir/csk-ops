import { createApp } from "../../apps/api/src/app";
import { createAccess } from "../../apps/api/src/auth/access";
import { readConfig } from "../../apps/api/src/config";
import { sampleOverview } from "../../apps/api/src/sample";

const { auth, localSignIn } = readConfig({ NODE_ENV: "development", APP_ORIGIN: "http://127.0.0.1:4180" });

const app = createApp({
  runtime: { version: "test", environment: "staging" },
  access: createAccess({ hub: undefined, cookies: auth.cookies, localSignIn }),
  readOverview: async () => sampleOverview(),
  webRoot: "./apps/web/dist",
});
Bun.serve({ hostname: "127.0.0.1", port: 4180, fetch: app.fetch });
