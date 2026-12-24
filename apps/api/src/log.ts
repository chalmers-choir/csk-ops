import { createLogger } from "@chalmers-choir/logging";

/** Pass IDs and counts as fields, never names or addresses of people. Pass a caught error as `err`. */
export const log = createLogger({ service: "csk-ops" });
