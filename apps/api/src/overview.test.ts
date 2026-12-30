import { expect, test } from "bun:test";
import { environmentStatus } from "./overview";
import type { Health } from "./sources/health";
import type { FeatureReport, PolledReport } from "./sources/logs";

const healthy: Health = { ok: true, version: "1.0.0" };

const report = (feature: string, state: FeatureReport["state"], reason?: string): FeatureReport => ({
  feature,
  state,
  version: "1.0.0",
  checkedAt: "2026-12-24T07:00:00.000Z",
  ...(reason && { reason }),
});

const logs = (stack: string, ...reports: FeatureReport[]) => ({
  value: new Map([[stack, new Map(reports.map((one) => [`${one.version}\0${one.feature}`, one]))]]),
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

test("missing logs are unknown, not a green or red feature result", () => {
  const { state } = environmentStatus("csk-hub", "production", healthy, { value: undefined, failed: true }, undefined);
  expect(state).toBe("unknown");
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

const newHealth: Health = { ok: true, version: "2.0.0" };
const newer = (feature: string, state: FeatureReport["state"]) => ({ ...report(feature, state), version: "2.0.0" });

test("a running new version never inherits old green or red feature reports", () => {
  for (const oldState of ["ok", "failed"] as const) {
    const previous = report("email", oldState);
    expect(environmentStatus("csk-hub", "production", newHealth, logs("csk-hub", previous), undefined)).toMatchObject({
      state: "no-reports",
      version: "2.0.0",
      featureStatus: "previous-version",
      features: [],
      previousFeatures: [{ feature: "email", version: "1.0.0", state: oldState }],
    });
    expect(
      environmentStatus(
        "csk-hub",
        "production",
        newHealth,
        logs("csk-hub", previous, newer("database", "ok")),
        undefined,
      ),
    ).toMatchObject({
      state: "no-reports",
      featureStatus: "partial",
      features: [{ feature: "database", version: "2.0.0" }],
      previousFeatures: [{ feature: "email" }],
    });
    expect(
      environmentStatus("csk-hub", "production", newHealth, logs("csk-hub", previous, newer("email", "ok")), undefined),
    ).toMatchObject({
      state: "works",
      features: [{ feature: "email", version: "2.0.0", state: "ok" }],
    });
  }
  expect(
    environmentStatus(
      "csk-hub",
      "production",
      newHealth,
      logs("csk-hub", report("email", "ok"), newer("email", "failed")),
      undefined,
    ).state,
  ).toBe("failing");
});

test("cached failures and successes are unknown when the logs are unavailable", () => {
  for (const oldState of ["ok", "failed"] as const) {
    const cached = { ...logs("csk-hub", newer("email", oldState)), failed: true };
    expect(environmentStatus("csk-hub", "production", newHealth, cached, undefined)).toMatchObject({
      state: "unknown",
      featureStatus: "unavailable",
      features: [{ state: oldState }],
    });
  }
  expect(
    environmentStatus("csk-hub", "production", newHealth, { value: new Map(), failed: false }, undefined),
  ).toMatchObject({
    state: "no-reports",
    featureStatus: "not-yet-reported",
  });
});

test("authenticated diagnostic version and observations survive public DNS, TLS or HTTP failure without showing green", () => {
  const empty = { value: new Map<string, Map<string, FeatureReport>>(), failed: false };
  const direct: PolledReport = {
    state: "fresh",
    checkedAt: "2026-12-24T07:00:00.000Z",
    version: "2.0.0",
    checks: [newer("database", "ok")],
  };
  const polled = { value: new Map([["csk-hub", direct]]), failed: false };
  for (const health of [
    { ok: false, reason: "dns" },
    { ok: false, reason: "tls" },
    { ok: false, reason: "http", status: 404 },
    { ok: false, reason: "invalid_response", status: 200 },
  ] as const) {
    expect(environmentStatus("csk-hub", "production", health, empty, "2.0.0", polled)).toMatchObject({
      state: "down",
      version: "2.0.0",
      versionFromDiagnostics: true,
      publicHealth: health,
      featureSource: { state: "fresh" },
      features: [{ feature: "database", state: "ok" }],
    });
  }
  expect(environmentStatus("csk-hub", "production", healthy, empty, undefined, polled)).toMatchObject({
    state: "failing",
    version: "2.0.0",
    versionFromDiagnostics: true,
    publicHealth: healthy,
    featureSource: { state: "fresh" },
  });
  const website = {
    value: new Map([
      [
        "chalmers-sangkor",
        {
          ...direct,
          checks: [{ ...newer("public-address", "failed"), state: "waiting" as const, reason: "domain_wait" }],
        },
      ],
    ]),
    failed: false,
  };
  expect(
    environmentStatus("chalmers-sangkor", "production", { ok: false, status: 404 }, empty, undefined, website),
  ).toMatchObject({
    state: "waiting",
    version: "2.0.0",
    featureSource: { state: "fresh" },
  });
  expect(
    environmentStatus("chalmers-sangkor", "production", { ok: false, reason: "tls" }, empty, undefined, website).state,
  ).toBe("down");
});
