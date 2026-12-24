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

/** Apps check their features every 5 minutes, so 11 minutes has at least two rounds. The health page in Grafana agrees. */
const window = "11m";

/** The latest result for each feature, by stack name. Takes only the known fields, and ignores other log lines. */
export function latestReports(response: unknown) {
  const latest = new Map<string, Map<string, FeatureReport>>();
  for (const { stream, values } of answer.parse(response).data.result) {
    for (const [, line] of values) {
      const parsed = entry.safeParse(parseJson(line));
      if (!parsed.success) continue;
      const { time, feature, state, reason, version } = parsed.data;
      const reports = latest.get(stream.stack) ?? new Map<string, FeatureReport>();
      latest.set(stream.stack, reports);
      const known = reports.get(feature);
      if (known && known.checkedAt >= time) continue;
      reports.set(feature, { feature, state, version, checkedAt: time, ...(reason && { reason }) });
    }
  }
  return latest;
}

export async function readFeatures(lokiUrl: string) {
  const stacks = apps.flatMap(({ id }) => environments.map((environment) => stackOf(id, environment)));
  const url = new URL(`${lokiUrl.replace(/\/$/, "")}/loki/api/v1/query_range`);
  url.searchParams.set("query", `{stack=~"${stacks.join("|")}"} |= "feature.checked"`);
  url.searchParams.set("since", window);
  url.searchParams.set("limit", "1000");
  return latestReports(await (await fetchOk(url)).json());
}

function parseJson(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}
