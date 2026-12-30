import { expect, test } from "bun:test";
import type { AppStatus, EnvironmentState } from "@csk-ops/shared/overview";
import { isPagePath } from "@csk-ops/shared/targets";
import { ago, headline, shortVersion, isUpdating, canReadDiagnostics, verifiedMaintenanceVersion } from "./words";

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

test("technical diagnostics are only prefetched for the Ops instance's own tiers", () => {
  expect(canReadDiagnostics("production", "production")).toBe(true);
  expect(canReadDiagnostics("production", "staging")).toBe(false);
  expect(canReadDiagnostics("production", "development")).toBe(false);
  expect(canReadDiagnostics("staging", "production")).toBe(false);
  expect(canReadDiagnostics("staging", "staging")).toBe(true);
  expect(canReadDiagnostics("staging", "development")).toBe(true);
  expect(canReadDiagnostics("local", "development")).toBe(false);
  expect(canReadDiagnostics(undefined, "development")).toBe(false);
});

test("sign-in accepts known navigation pages and alert hashes, not arbitrary return paths", () => {
  for (const path of ["/", "/infrastructure", "/tools", "/maintenance", "/csk-bookie#staging"])
    expect(isPagePath(path)).toBe(true);
  for (const path of [
    "//example.com",
    "/tools#production",
    "/unknown",
    "/csk-bookie#preview",
    "/api/session",
    "/tools?next=other",
  ])
    expect(isPagePath(path)).toBe(false);
});

test("maintenance accepts matching public and authoritative diagnostic versions, not uncertain evidence", () => {
  const now = Date.parse("2026-12-30T06:00:00Z");
  const checkedAt = new Date(now).toISOString();
  const version = "1.2.3";
  const status = { ...app("Hub", "works").environments[0]!, version, publicHealth: { ok: true as const, version } };
  expect(verifiedMaintenanceVersion(status, checkedAt, now)).toBe(version);
  const authoritative = { ...status, versionFromDiagnostics: true, featureSource: { state: "fresh" as const } };
  expect(verifiedMaintenanceVersion(authoritative, checkedAt, now)).toBe(version);
  for (const unsafe of [
    { ...authoritative, publicHealth: { ok: true as const, version: "9.0.0" } },
    { ...authoritative, publicHealth: { ok: false as const } },
    { ...authoritative, publicHealth: undefined },
    { ...authoritative, version: undefined },
    { ...authoritative, featureSource: { state: "stale" as const } },
    { ...authoritative, featureSource: undefined },
    { ...authoritative, state: "down" as const },
    { ...status, versionFromLogs: true },
  ])
    expect(verifiedMaintenanceVersion(unsafe, checkedAt, now)).toBeUndefined();
  expect(verifiedMaintenanceVersion(authoritative, undefined, now)).toBeUndefined();
  expect(verifiedMaintenanceVersion(authoritative, checkedAt, now + 60_001)).toBeUndefined();
  expect(verifiedMaintenanceVersion(authoritative, checkedAt, now - 1_000)).toBe(version);
});
