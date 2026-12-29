import { createLogger } from "@chalmers-choir/logging";
import type { PublicRuntime } from "@chalmers-choir/runtime";

/** Pass IDs and counts as fields, never names or addresses of people. Pass a caught error as `err`. */
export let log = createLogger({ service: "csk-ops" });

/** Keep the bootstrap logger until runtime validation succeeds. */
export function initializeLogging(runtime: PublicRuntime, env: NodeJS.ProcessEnv) {
  log = createLogger({ runtime, env });
}
