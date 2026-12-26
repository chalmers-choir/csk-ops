import { createApp } from "../../apps/api/src/app";
import { createAccess } from "../../apps/api/src/auth/access";
import { sampleOverview } from "../../apps/api/src/sample";

const app = createApp({
  runtime: { version: "test", environment: "staging" },
  access: createAccess({ hub: undefined, cookieSecret: crypto.randomUUID(), origin: new URL("http://127.0.0.1") }),
  readOverview: async () => sampleOverview(),
  webRoot: "./apps/web/dist",
});
Bun.serve({ hostname: "127.0.0.1", port: 4180, fetch: app.fetch });
