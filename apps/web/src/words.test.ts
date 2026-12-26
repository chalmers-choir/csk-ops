import { expect, test } from "bun:test";
import type { AppStatus, EnvironmentState } from "@csk-ops/shared/overview";
import { ago, headline, shortVersion, isUpdating } from "./words";

const app = (name: string, production: EnvironmentState, staging: EnvironmentState = "works"): AppStatus => ({
  id: "csk-hub",
  name,
  environments: [
    { environment: "production", address: "", state: production, features: [] },
    { environment: "staging", address: "", state: staging, features: [] },
  ],
});

test("the headline is about production, with the worst first", () => {
  expect(headline([app("Hub", "works", "down"), app("Website", "waiting")])).toEqual({
    good: false,
    text: "Website is waiting for the domain in production",
  });
  expect(headline([app("Hub", "unknown")]).good).toBe(false);
  expect(headline([app("Hub", "works", "down")]).good).toBe(true);
  expect(headline([app("Hub", "failing"), app("Bookie", "no-reports")]).text).toBe(
    "Hub and Bookie have a problem in production",
  );
  expect(headline([app("Hub", "failing"), app("Bookie", "down")]).text).toBe("Bookie is down in production");
});

test("versions from a pull request on dev are shortened", () => {
  expect(shortVersion("dev-4b6ba437e207bc275a4b32dda75251c71815913a-51496235566-1")).toBe("dev-4b6ba43");
  expect(shortVersion("1.0.0-beta.2")).toBe("1.0.0-beta.2");
});

test("times are relative", () => {
  const now = Date.parse("2026-12-24T12:00:00Z");
  expect(ago("2026-12-24T11:59:50Z", now)).toBe("just now");
  expect(ago("2026-12-24T11:42:00Z", now)).toBe("18 minutes ago");
  expect(ago("2026-12-24T07:00:00Z", now)).toBe("5 hours ago");
  expect(ago("2026-12-23T07:00:00Z", now)).toBe("yesterday");
});

test("a stale target or log-only version is not an update on its way", () => {
  const status = { ...app("Hub", "works").environments[0]!, version: "1.0.0", wantedVersion: "2.0.0" };
  expect(isUpdating(status)).toBe(true);
  expect(isUpdating({ ...status, wantedVersionStatus: "stale" })).toBe(false);
  expect(isUpdating({ ...status, versionFromLogs: true })).toBe(false);
});
