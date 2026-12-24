import { expect, test } from "bun:test";
import { environmentStatus } from "./overview";
import type { FeatureReport } from "./sources/features";
import type { Health } from "./sources/health";

const healthy: Health = { ok: true, version: "1.0.0" };

const report = (feature: string, state: FeatureReport["state"], reason?: string): FeatureReport => ({
  feature,
  state,
  version: "1.0.0",
  checkedAt: "2026-12-24T07:00:00.000Z",
  ...(reason && { reason }),
});

const logs = (stack: string, ...reports: FeatureReport[]) => ({
  value: new Map([[stack, new Map(reports.map((one) => [one.feature, one]))]]),
  failed: false,
});

test("an app works when it answers and no feature fails", () => {
  const features = logs("csk-hub", report("email", "off"), report("database", "ok"));
  expect(environmentStatus("csk-hub", "production", healthy, features, "1.1.0")).toMatchObject({
    state: "works",
    version: "1.0.0",
    wantedVersion: "1.1.0",
    features: [{ feature: "database" }, { feature: "email" }],
  });
});

test("a failed feature, no reports and no answer are told apart", () => {
  const state = (health: Health, features: Parameters<typeof environmentStatus>[3]) =>
    environmentStatus("csk-hub", "staging", health, features, undefined).state;
  const failing = logs("csk-hub-staging", report("email", "failed", "timeout"));
  expect(state(healthy, failing)).toBe("failing");
  expect(state(healthy, logs("csk-hub", report("database", "ok")))).toBe("no-reports");
  expect(state({ ok: false, status: 503 }, failing)).toBe("down");
  expect(state({ ok: false }, failing)).toBe("down");
});

test("missing logs don't count as an app's problem", () => {
  const { state } = environmentStatus("csk-hub", "production", healthy, { value: undefined, failed: true }, undefined);
  expect(state).toBe("works");
});

test("the new website waits for the domain while the old one answers there", () => {
  const status = (health: Health, reason: string) =>
    environmentStatus(
      "chalmers-sangkor",
      "production",
      health,
      logs("chalmers-sangkor", report("public-address", "failed", reason)),
      undefined,
    );
  expect(status({ ok: false, status: 404 }, "http_404")).toMatchObject({ state: "waiting", version: "1.0.0" });
  expect(status({ ok: false }, "timeout").state).toBe("down");
  expect(status({ ok: false, status: 502 }, "http_404").state).toBe("down");
});

test("the exception for the domain covers only production and those two checks", () => {
  const failed = (stack: string, feature: string) => logs(stack, report(feature, "failed", "http_404"));
  const state = (...[app, environment, stack, feature]: ["csk-bookie", "production" | "staging", string, string]) =>
    environmentStatus(app, environment, healthy, failed(stack, feature), undefined).state;
  expect(state("csk-bookie", "production", "csk-bookie", "website")).toBe("waiting");
  expect(state("csk-bookie", "staging", "csk-bookie-staging", "website")).toBe("failing");
  expect(state("csk-bookie", "production", "csk-bookie", "hub-sign-in")).toBe("failing");
});
