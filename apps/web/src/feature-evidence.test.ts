import { expect, test } from "bun:test";
import type { DiagnosticAnswer } from "@csk-ops/shared/diagnostics";
import type { EnvironmentStatus } from "@csk-ops/shared/overview";
import { directEnvironmentState, directFeatureChecks } from "./feature-evidence";

const checkedAt = "2026-12-29T06:00:00.000Z";
const status: EnvironmentStatus = {
  environment: "production",
  address: "https://bookie.chalmerssangkor.se",
  state: "waiting",
  version: "1.0.0",
  features: [{ feature: "website", state: "waiting", checkedAt, reason: "http_404", version: "1.0.0" }],
};
const answer: DiagnosticAnswer<"feature-health"> = {
  state: "fresh",
  fetchedAt: checkedAt,
  value: {
    runtime: { appId: "csk-bookie", environment: "production", version: "1.0.0" },
    checks: [{ feature: "website", state: "failed", reason: "error", checkedAt, durationMs: 5 }],
  },
};

test("only fresh, verified version-matched direct evidence can replace Loki", () => {
  expect(directFeatureChecks("csk-bookie", status, answer, false, false)).toHaveLength(1);
  for (const candidate of [
    undefined,
    { state: "unavailable" },
    { state: "unconfigured" },
    { ...answer, state: "stale" },
  ] as const)
    expect(directFeatureChecks("csk-bookie", status, candidate, false, false)).toBeUndefined();
  expect(directFeatureChecks("csk-bookie", { ...status, version: "2.0.0" }, answer, false, false)).toBeUndefined();
  expect(directFeatureChecks("csk-bookie", { ...status, versionFromLogs: true }, answer, false, false)).toBeUndefined();
  expect(directFeatureChecks("csk-bookie", status, answer, true, false)).toBeUndefined();
  expect(directFeatureChecks("csk-bookie", status, answer, false, true)).toBeUndefined();
  expect(directFeatureChecks("csk-hub", status, answer, false, false)).toBeUndefined();
});

test("domain wait classification requires matching current log; other failures and unavailable evidence remain failures", () => {
  expect(directFeatureChecks("csk-bookie", status, answer, false, false)?.[0]?.state).toBe("waiting");
  expect(
    directFeatureChecks("csk-bookie", { ...status, featureStatus: "unavailable" }, answer, false, false)?.[0]?.state,
  ).toBe("failed");
  const timeout: DiagnosticAnswer<"feature-health"> = {
    ...answer,
    value: {
      ...answer.value,
      checks: [{ feature: "website", state: "failed", reason: "timeout", checkedAt, durationMs: 5 }],
    },
  };
  expect(directFeatureChecks("csk-bookie", status, timeout, false, false)?.[0]?.state).toBe("failed");
  const recovered: DiagnosticAnswer<"feature-health"> = {
    ...answer,
    value: { ...answer.value, checks: [{ feature: "website", state: "ok", checkedAt, durationMs: 5 }] },
  };
  expect(directFeatureChecks("csk-bookie", status, recovered, false, false)?.[0]?.state).toBe("ok");
  expect(directEnvironmentState(status, directFeatureChecks("csk-bookie", status, recovered, false, false)!)).toBe(
    "works",
  );
  expect(directEnvironmentState({ ...status, state: "down" }, [])).toBe("down");
  expect(directEnvironmentState(status, [])).toBe("no-reports");
});
