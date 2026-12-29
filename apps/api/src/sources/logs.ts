import type { FeatureCheck, FeatureSource } from "@csk-ops/shared/overview";
import { apps, environments, isAppId, stackOf } from "@csk-ops/shared/targets";
import * as z from "zod";
import { currentObservation, maxObservationReuseMs, pollEnvironments, pollFreshnessMs } from "./feature-policy";
import { fetchOk } from "./source";

export type FeatureReport = {
  feature: string;
  state: "ok" | "failed" | "off";
  reason?: string;
  version: string;
  checkedAt: string;
};

export type FeatureReports = Map<string, Map<string, FeatureReport>>;

const entry = z.object({
  msg: z.literal("feature.checked"),
  time: z.string(),
  version: z.string(),
  feature: z.string(),
  state: z.enum(["ok", "failed", "off"]),
  reason: z.string().optional(),
});

const answer = z.object({
  data: z.object({
    result: z.array(
      z.object({
        stream: z.object({ stack: z.string() }),
        values: z.array(z.tuple([z.string(), z.string()]).rest(z.unknown())),
      }),
    ),
  }),
});

/** Apps check their features every 5 minutes, so 11 minutes has at least two rounds. The alerts in Grafana agree. */
const window = "11m";

/** The latest result for each feature and version, by stack name. Takes only the known fields, and ignores other log lines. */
export function latestReports(response: unknown) {
  const latest: FeatureReports = new Map();
  for (const { stream, values } of answer.parse(response).data.result) {
    for (const [, line] of values) {
      const parsed = entry.safeParse(parseJson(line));
      if (!parsed.success) continue;
      const { time, feature, state, reason, version } = parsed.data;
      const reports = latest.get(stream.stack) ?? new Map<string, FeatureReport>();
      latest.set(stream.stack, reports);
      const key = `${version}\0${feature}`;
      const known = reports.get(key);
      if (known && known.checkedAt >= time) continue;
      reports.set(key, { feature, state, version, checkedAt: time, ...(reason && { reason }) });
    }
  }
  return latest;
}

const stacks = apps.flatMap(({ id }) => environments.map((environment) => stackOf(id, environment))).join("|");

async function askLoki(lokiUrl: string, path: string, parameters: Record<string, string>): Promise<unknown> {
  const url = new URL(`${lokiUrl.replace(/\/$/, "")}/loki/api/v1/${path}`);
  url.search = new URLSearchParams(parameters).toString();
  return (await fetchOk(url)).json();
}

export async function readFeatures(lokiUrl: string) {
  const query = `{stack=~"${stacks}"} |= "feature.checked"`;
  return latestReports(await askLoki(lokiUrl, "query_range", { query, since: window, limit: "1000" }));
}

const counts = z.object({
  data: z.object({
    result: z.array(z.object({ metric: z.object({ stack: z.string() }), value: z.tuple([z.number(), z.string()]) })),
  }),
});

/** Errors in the last day, by stack name. A stack without errors is missing. */
export function errorCounts(response: unknown) {
  return new Map(counts.parse(response).data.result.map(({ metric, value }) => [metric.stack, Number(value[1])]));
}

export async function readErrors(lokiUrl: string) {
  const query = `sum by (stack) (count_over_time({stack=~"${stacks}", level=~"error|fatal"}[1d]))`;
  return errorCounts(await askLoki(lokiUrl, "query", { query }));
}

function parseJson(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}

const safeVersion = z.string().regex(/^[a-zA-Z0-9._+-]{1,128}$/);
const pollTarget = { targetApp: z.string().refine(isAppId), targetEnvironment: z.enum(environments) };
const sourceEvent = z.object({
  ...pollTarget,
  msg: z.literal("ops.feature-source"),
  targetVersion: safeVersion.optional(),
  state: z.enum(["fresh", "unavailable", "stale", "unconfigured", "version_mismatch"]),
  checkedAt: z.iso.datetime(),
  featureCount: z.number().int().min(1).max(64).optional(),
});
const pollEvent = z.object({
  ...pollTarget,
  msg: z.literal("ops.feature-polled"),
  targetVersion: safeVersion,
  feature: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/),
  state: z.enum(["ok", "off", "failed", "waiting"]),
  checkedAt: z.iso.datetime(),
  collectedAt: z.iso.datetime(),
  reuseMs: z.number().int().nonnegative().max(maxObservationReuseMs).optional(),
  reason: z.enum(["timeout", "error", "http_4xx", "domain_wait"]).optional(),
});

const polledEvent = z.discriminatedUnion("msg", [sourceEvent, pollEvent]);

export type PolledReport = FeatureSource & { version?: string; checks: FeatureCheck[] };

/** Only the latest complete source round from the responsible Ops stack counts. */
export function latestPolledReports(response: unknown, now = Date.now()) {
  const sources = new Map<string, z.infer<typeof sourceEvent>>();
  const rows = new Map<string, Map<string, FeatureCheck>>();
  for (const { stream, values } of answer.parse(response).data.result) {
    const owned =
      stream.stack === "csk-ops"
        ? pollEnvironments("production")
        : stream.stack === "csk-ops-staging"
          ? pollEnvironments("staging")
          : [];
    for (const [, line] of values) {
      const parsed = polledEvent.safeParse(parseJson(line));
      if (!parsed.success) continue;
      const event = parsed.data;
      if (!owned.includes(event.targetEnvironment)) continue;
      const target = stackOf(event.targetApp, event.targetEnvironment);
      if (event.msg === "ops.feature-source") {
        const previous = sources.get(target);
        // A future marker is invalid, not a reason to conceal newer normal reports.
        if (Date.parse(event.checkedAt) > now + 60_000) continue;
        if (!previous || Date.parse(previous.checkedAt) < Date.parse(event.checkedAt)) sources.set(target, event);
      } else {
        const key = `${target}\0${event.targetVersion}\0${event.collectedAt}`;
        const observations = rows.get(key) ?? new Map<string, FeatureCheck>();
        rows.set(key, observations);
        const { feature, state, checkedAt, targetVersion: version, reason, reuseMs } = event;
        observations.set(feature, {
          feature,
          state,
          checkedAt,
          version,
          ...(reuseMs !== undefined && { reuseMs }),
          ...(reason && { reason }),
        });
      }
    }
  }
  const latest = new Map<string, PolledReport>();
  for (const [target, source] of sources) {
    const { checkedAt, targetVersion: version } = source;
    let state = source.state;
    const checks = [...(rows.get(`${target}\0${version}\0${checkedAt}`)?.values() ?? [])];
    if (now - Date.parse(checkedAt) > pollFreshnessMs) state = "stale";
    else if (state === "fresh") {
      if (!version || !source.featureCount || checks.length !== source.featureCount) state = "unavailable";
      else if (checks.some((check) => !currentObservation(source.targetApp, check, now))) state = "stale";
    }
    latest.set(target, { state, checkedAt, version, checks: state === "fresh" ? checks : [] });
  }
  return latest;
}

export async function readPolledFeatures(lokiUrl: string) {
  const query = '{stack=~"csk-ops|csk-ops-staging"} |~ "ops.feature-(polled|source)"';
  return latestPolledReports(await askLoki(lokiUrl, "query_range", { query, since: window, limit: "5000" }));
}
