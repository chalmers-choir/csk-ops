import { apps, environments, stackOf } from "@csk-ops/shared/targets";
import * as z from "zod";
import { fetchOk } from "./source";

export type FeatureReport = {
  feature: string;
  state: "ok" | "failed" | "off";
  reason?: string;
  version: string;
  checkedAt: string;
};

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
  const latest = new Map<string, Map<string, FeatureReport>>();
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
