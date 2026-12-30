import { expect, test } from "bun:test";
import type { DiagnosticAnswer, ObservedCheck } from "@csk-ops/shared/diagnostics";
import { apps, type AppId, type Environment } from "@csk-ops/shared/targets";
import { environmentStatus } from "../overview";
import type { ReadDiagnostics } from "./diagnostics";
import { createFeaturePoller, pollFeatures, startFeaturePoller } from "./feature-poller";
import { latestPolledReports, type FeatureReport } from "./logs";

const collected = "2026-12-29T06:05:00.000Z";
const checkedAt = "2026-12-29T06:04:00.000Z";
const now = Date.parse(collected);
const version = "1.2.0";

type Fields = Record<string, string | number>;
function round() {
  const events: Fields[] = [];
  const emit = (msg: string, fields: Fields) => events.push({ msg, ...fields });
  return { events, emit };
}

const direct = (appId: AppId, environment: Environment, changes: Partial<DiagnosticAnswer<"feature-health">> = {}) =>
  ({
    state: "fresh",
    fetchedAt: checkedAt,
    value: {
      runtime: { appId, environment, version },
      checks: [{ feature: "database", state: "ok", checkedAt, durationMs: 1 }],
    },
    ...changes,
  }) as DiagnosticAnswer<"feature-health">;

const noLogs = async () => new Map<string, Map<string, FeatureReport>>();
const loki = (events: Fields[], stack = "csk-ops-staging") => ({
  data: {
    result: [{ stream: { stack }, values: events.map((event, index) => [String(index), JSON.stringify(event)]) }],
  },
});

test("a server round queries only configured tier feature health, binds authenticated runtime version and publishes original observation", async () => {
  const { events, emit } = round();
  const called: string[] = [];
  await pollFeatures({
    environment: "staging",
    configured: (tier) => tier === "staging",
    legacy: noLogs,
    diagnostics: (async (app, tier, kind) => {
      called.push(`${app}/${tier}/${kind}`);
      return direct(app, tier);
    }) as ReadDiagnostics,
    now: () => now,
    emit,
  });
  expect(called).toEqual(apps.map(({ id }) => `${id}/staging/feature-health`));
  expect(events.filter((event) => event.msg === "ops.feature-polled")).toHaveLength(5);
  expect(events.filter((event) => event.state === "unconfigured")).toHaveLength(5);
  expect(events.some((event) => event.targetEnvironment === "production")).toBe(false);
  const parsed = latestPolledReports(loki(events), now).get("klokkylen-staging")!;
  expect(parsed).toEqual({
    state: "fresh",
    checkedAt: collected,
    version,
    checks: [{ feature: "database", state: "ok", checkedAt, version }],
  });
});

test("production only: unavailable, empty, stale and incompatible diagnostic identity never become fresh", async () => {
  const { events, emit } = round();
  const diagnostics = (async (app, tier) => {
    expect(tier).toBe("production");
    if (app === "csk-hub") return { state: "unavailable" };
    if (app === "csk-bookie") return direct(app, tier, { state: "stale" });
    if (app === "utantill")
      return direct(app, tier, { value: { runtime: { appId: app, environment: tier, version }, checks: [] } });
    if (app === "klokkylen") return direct(app, "staging");
    return direct(app, tier);
  }) as ReadDiagnostics;
  await pollFeatures({
    environment: "production",
    configured: () => true,
    legacy: noLogs,
    diagnostics,
    emit,
    now: () => now,
  });
  expect(
    events
      .filter((event) => event.msg === "ops.feature-source")
      .map(({ targetApp, state }) => [targetApp, state])
      .sort(),
  ).toEqual([
    ["chalmers-sangkor", "fresh"],
    ["csk-bookie", "stale"],
    ["csk-hub", "unavailable"],
    ["klokkylen", "unavailable"],
    ["utantill", "unavailable"],
  ]);
  expect(events.filter((event) => event.msg === "ops.feature-polled")).toEqual([
    expect.objectContaining({ targetApp: "chalmers-sangkor", targetVersion: version }),
  ]);
});

test("Hub and Bookie's deliberately reused SMTP samples are accepted for 35 minutes, ordinary stale observations are not", async () => {
  const { events, emit } = round();
  const old = new Date(now - 29 * 60_000).toISOString();
  const diagnostics = (async (app, tier) =>
    direct(app, tier, {
      value: {
        runtime: { appId: app, environment: tier, version },
        checks: [{ feature: "email", state: "ok", checkedAt: old }],
      },
    })) as ReadDiagnostics;
  await pollFeatures({
    environment: "production",
    configured: () => true,
    legacy: noLogs,
    diagnostics,
    emit,
    now: () => now,
  });
  expect(events.filter(({ msg }) => msg === "ops.feature-polled")).toEqual([
    expect.objectContaining({ targetApp: "csk-hub", checkedAt: old }),
    expect.objectContaining({ targetApp: "csk-bookie", checkedAt: old }),
  ]);
  expect(events.filter(({ state }) => state === "stale")).toHaveLength(3);
});

test("Hub cannot report fresh when its non-email check is stale or its cached SMTP observation has expired", async () => {
  for (const [feature, ageMinutes] of [
    ["database", 12],
    ["email", 36],
  ] as const) {
    const { events, emit } = round();
    const diagnostics = (async (app, tier) =>
      direct(app, tier, {
        value: {
          runtime: { appId: app, environment: tier, version },
          checks: [{ feature, state: "ok", checkedAt: new Date(now - ageMinutes * 60_000).toISOString() }],
        },
      })) as ReadDiagnostics;
    await pollFeatures({
      environment: "production",
      configured: () => true,
      legacy: noLogs,
      diagnostics,
      emit,
      now: () => now,
    });
    expect(events.filter(({ targetApp }) => targetApp === "csk-hub")).toEqual([
      expect.objectContaining({ msg: "ops.feature-source", state: "stale" }),
    ]);
  }
});

test("declared reuse applies to any app or feature and survives the collector and Loki round trip", async () => {
  const { events, emit } = round();
  const old = new Date(now - 29 * 60_000).toISOString();
  const reuseMs = 30 * 60_000;
  await pollFeatures({
    environment: "production",
    configured: () => true,
    legacy: noLogs,
    emit,
    now: () => now,
    diagnostics: (async (app, tier) =>
      direct(app, tier, {
        value: {
          runtime: { appId: app, environment: tier, version },
          checks: [{ feature: "storage", state: "ok", checkedAt: old, reuseMs }],
        },
      })) as ReadDiagnostics,
  });
  const rows = events.filter(({ msg }) => msg === "ops.feature-polled");
  expect(rows).toHaveLength(apps.length);
  expect(rows.every((row) => row.checkedAt === old && row.collectedAt === collected && row.reuseMs === reuseMs)).toBe(
    true,
  );
  const reports = (at: number) => latestPolledReports(loki(events, "csk-ops"), at);
  for (const { id } of apps) {
    expect(reports(now).get(id)).toMatchObject({
      state: "fresh",
      checks: [{ feature: "storage", checkedAt: old, reuseMs }],
    });
    expect(reports(now + 7 * 60_000).get(id)).toMatchObject({ state: "stale", checks: [] });
  }
  // Completeness and the round's own age remain independent of a row's reuse duration.
  const recent = rows.map((row) => ({ ...row, checkedAt }));
  const markers = events.filter(({ msg }) => msg === "ops.feature-source");
  const aged = latestPolledReports(loki([...markers, ...recent], "csk-ops"), now + 12 * 60_000);
  expect(aged.get("klokkylen")).toMatchObject({ state: "stale", checks: [] });
  const invalid = rows.map((row) => ({ ...row, reuseMs: reuseMs + 1 }));
  expect(latestPolledReports(loki([...markers, ...invalid], "csk-ops"), now).get("klokkylen")).toMatchObject({
    state: "unavailable",
    checks: [],
  });
});

test("explicit reuse overrides legacy allowances, and invalid reuse is never fresh", async () => {
  const old = new Date(now - 12 * 60_000).toISOString();
  const { events, emit } = round();
  await pollFeatures({
    environment: "production",
    configured: () => true,
    legacy: noLogs,
    emit,
    now: () => now,
    diagnostics: (async (app, tier) => {
      const check: ObservedCheck =
        app === "csk-hub"
          ? { feature: "email", state: "ok", checkedAt: old, reuseMs: 0 }
          : app === "csk-bookie"
            ? { feature: "email", state: "failed", checkedAt: old, reuseMs: 5 * 60_000 }
            : app === "klokkylen"
              ? { feature: "storage", state: "ok", checkedAt, reuseMs: 30 * 60_000 + 1 }
              : app === "utantill"
                ? { feature: "storage", state: "ok", checkedAt: old, reuseMs: 15_000 }
                : { feature: "storage", state: "off", checkedAt, reuseMs: 1 };
      return direct(app, tier, { value: { runtime: { appId: app, environment: tier, version }, checks: [check] } });
    }) as ReadDiagnostics,
  });
  expect(events).toHaveLength(apps.length);
  expect(events.every((event) => event.msg === "ops.feature-source" && event.state === "stale")).toBe(true);
});

test("zero reuse is carried through when checks succeed, fail or are disabled", async () => {
  const { events, emit } = round();
  await pollFeatures({
    environment: "production",
    configured: () => true,
    legacy: noLogs,
    emit,
    now: () => now,
    diagnostics: (async (app, tier) =>
      direct(app, tier, {
        value: {
          runtime: { appId: app, environment: tier, version },
          checks: [
            { feature: "database", state: "ok", checkedAt, reuseMs: 0 },
            { feature: "storage", state: "failed", checkedAt, reuseMs: 0, reason: "timeout" },
            { feature: "email", state: "off", checkedAt, reuseMs: 0 },
          ],
        },
      })) as ReadDiagnostics,
  });
  const report = latestPolledReports(loki(events, "csk-ops"), now).get("csk-hub");
  expect(report).toMatchObject({
    state: "fresh",
    checks: [
      { feature: "database", state: "ok", reuseMs: 0 },
      { feature: "storage", state: "failed", reuseMs: 0 },
      { feature: "email", state: "off", reuseMs: 0 },
    ],
  });
});

test("domain wait is limited to matching production domain evidence, never a generic timeout", async () => {
  const legacy: FeatureReport = { feature: "website", state: "failed", checkedAt, version, reason: "http_404" };
  for (const reason of ["error", "timeout", "http_4xx"] as const) {
    const { events, emit } = round();
    await pollFeatures({
      environment: "production",
      configured: () => true,
      emit,
      now: () => now,
      legacy: async () => new Map([["csk-bookie", new Map([[`${version}\0website`, legacy]])]]),
      diagnostics: (async (app, tier) =>
        direct(app, tier, {
          value: {
            runtime: { appId: app, environment: tier, version },
            checks: [{ feature: "website", state: "failed", checkedAt, durationMs: 3, reason }],
          },
        })) as ReadDiagnostics,
    });
    const checks = events.filter(({ msg }) => msg === "ops.feature-polled");
    const bookie = checks.find(({ targetApp }) => targetApp === "csk-bookie");
    expect(bookie?.state).toBe(reason === "timeout" ? "failed" : "waiting");
    expect(checks.filter(({ targetApp }) => targetApp !== "csk-bookie").every(({ state }) => state === "failed")).toBe(
      true,
    );
  }
});

test("a later failed marker invalidates the old success; incomplete, wrong-stack and aging rounds never count", () => {
  const marker = {
    msg: "ops.feature-source",
    targetApp: "klokkylen",
    targetEnvironment: "staging",
    targetVersion: version,
    state: "fresh",
    checkedAt: collected,
    featureCount: 1,
  };
  const feature = {
    ...marker,
    msg: "ops.feature-polled",
    collectedAt: collected,
    checkedAt,
    feature: "database",
    state: "ok",
  };
  const parse = (events: Fields[], time = now, stack?: string) =>
    latestPolledReports(loki(events, stack), time).get("klokkylen-staging");
  expect(parse([marker, feature])?.state).toBe("fresh");
  expect(parse([marker])?.state).toBe("unavailable");
  expect(parse([marker, feature], now + 12 * 60_000)?.state).toBe("stale");
  expect(parse([marker, feature], now, "csk-ops")).toBeUndefined();
  expect(
    parse(
      [marker, feature, { ...marker, checkedAt: new Date(now + 10).toISOString(), state: "unavailable" }],
      now + 10,
    ),
  ).toMatchObject({ state: "unavailable", checks: [] });
  const legacy = { value: new Map<string, Map<string, FeatureReport>>(), failed: false };
  const value = latestPolledReports(loki([marker, feature]), now);
  const status = (servingVersion: string, reports = { value, failed: false }) =>
    environmentStatus("klokkylen", "staging", { ok: true, version: servingVersion }, legacy, undefined, reports);
  expect(status(version)).toMatchObject({
    state: "works",
    featureSource: { state: "fresh" },
    features: [{ feature: "database" }],
  });
  expect(status("2.0.0")).toMatchObject({
    state: "failing",
    version,
    versionFromDiagnostics: true,
    publicHealth: { ok: true, version: "2.0.0" },
    featureSource: { state: "fresh" },
    features: [{ feature: "database" }],
  });
  expect(status(version, { value, failed: true })).toMatchObject({
    state: "no-reports",
    featureSource: { state: "stale" },
    features: [],
  });
});

test("poller starts without a browser, skips overlap and stops cleanly after in-flight work", async () => {
  let count = 0;
  let release!: () => void;
  const stop = startFeaturePoller(() => {
    count++;
    return new Promise<void>((resolve) => {
      release = resolve;
    });
  }, 5);
  await Bun.sleep(20);
  expect(count).toBe(1);
  const stopping = stop();
  release();
  await stopping;
  await Bun.sleep(15);
  expect(count).toBe(1);
});

test("one indefinitely stalled target cannot prevent a completed round or fresh reports in the next round", async () => {
  const { events, emit } = round();
  const poll = () =>
    pollFeatures({
      environment: "staging",
      configured: () => true,
      legacy: noLogs,
      diagnostics: (async (app, tier) =>
        app === "klokkylen" && tier === "staging" ? new Promise(() => {}) : direct(app, tier)) as ReadDiagnostics,
      now: () => now,
      emit,
      targetDeadlineMs: 20,
    });
  await poll();
  expect(events.filter(({ msg, state }) => msg === "ops.feature-source" && state === "fresh")).toHaveLength(9);
  expect(events.filter(({ msg, state }) => msg === "ops.feature-source" && state === "unavailable")).toEqual([
    expect.objectContaining({ targetApp: "klokkylen", targetEnvironment: "staging" }),
  ]);
  await poll();
  expect(events.filter(({ msg, state }) => msg === "ops.feature-source" && state === "fresh")).toHaveLength(18);
});

test("manual reload only probes one target, coalesces callers and retains original observation and cooldown", async () => {
  let time = now;
  const { events, emit } = round();
  const calls: string[] = [];
  const poller = createFeaturePoller({
    environment: "staging",
    configured: (tier) => tier === "staging",
    legacy: noLogs,
    now: () => time,
    emit,
    diagnostics: (async (app, tier, kind) => {
      calls.push(`${app}/${tier}/${kind}`);
      return direct(app, tier);
    }) as ReadDiagnostics,
  });
  const first = poller.reload("klokkylen", "staging");
  const second = poller.reload("klokkylen", "staging");
  expect(await first).toEqual({ state: "fresh", checkedAt: collected, reused: false });
  expect(await second).toEqual({ state: "fresh", checkedAt: collected, reused: true });
  expect(await poller.reload("klokkylen", "staging")).toMatchObject({ reused: true });
  expect(await poller.reload("klokkylen", "production")).toMatchObject({ state: "unconfigured" });
  expect(await poller.reload("klokkylen", "development")).toMatchObject({ state: "unconfigured" });
  expect(calls).toEqual(["klokkylen/staging/feature-health"]);
  expect(events).toEqual([
    expect.objectContaining({ msg: "ops.feature-polled", trigger: "manual", checkedAt, collectedAt: collected }),
    expect.objectContaining({ msg: "ops.feature-source", trigger: "manual", checkedAt: collected }),
  ]);
  const report = poller.recent("klokkylen", "staging");
  expect(latestPolledReports(loki(events), time).get("klokkylen-staging")).toEqual(report);
  const legacy = { value: new Map<string, Map<string, FeatureReport>>(), failed: false };
  // The fresh observation is already visible before Loki ingests the new marker. A public version mismatch stays failing.
  expect(
    environmentStatus(
      "klokkylen",
      "staging",
      { ok: true, version: "2.0.0" },
      legacy,
      undefined,
      { value: new Map(), failed: false },
      report,
    ),
  ).toMatchObject({
    state: "failing",
    featureSource: { state: "fresh" },
    features: [{ feature: "database", checkedAt }],
  });
  time += 30_000;
  expect((await poller.reload("klokkylen", "staging")).reused).toBe(false);
  expect(calls).toHaveLength(2);
  time += 60_000;
  expect(poller.recent("klokkylen", "staging")).toBeUndefined();
});

test("manual and scheduled polls share the same bounded in-flight target; a stalled target doesn't block another reload", async () => {
  const { events, emit } = round();
  const calls: string[] = [];
  const poller = createFeaturePoller({
    environment: "production",
    configured: () => true,
    legacy: noLogs,
    now: () => now,
    emit,
    targetDeadlineMs: 25,
    diagnostics: (async (app, tier, kind) => {
      calls.push(`${app}/${tier}/${kind}`);
      return app === "klokkylen" ? new Promise(() => {}) : direct(app, tier);
    }) as ReadDiagnostics,
  });
  const scheduled = poller.pollAll();
  const stalled = poller.reload("klokkylen", "production");
  expect(await poller.reload("utantill", "production")).toMatchObject({ state: "fresh", reused: true });
  expect(await stalled).toMatchObject({ state: "unavailable", reused: true });
  await scheduled;
  expect(calls).toHaveLength(apps.length);
  expect(events.filter(({ msg, targetApp }) => msg === "ops.feature-source" && targetApp === "klokkylen")).toEqual([
    expect.objectContaining({ state: "unavailable", trigger: "scheduled" }),
  ]);
  expect(await poller.reload("klokkylen", "production")).toMatchObject({ state: "unavailable", reused: true });
  expect(calls).toHaveLength(apps.length);
});
