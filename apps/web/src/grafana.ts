import { stackOf, type AppId, type Environment } from "@csk-ops/shared/targets";

/** Logs and graphs stay in Grafana, and CSK Ops links to them. */
const grafana = "https://grafana.chalmerssangkor.se";

/** The dashboard "CSK apps", in csk-infra. */
export function graphsUrl(app: AppId, environment: Environment) {
  return `${grafana}/d/csk-apps?${new URLSearchParams({ "var-app": app, "var-environment": environment })}`;
}

export function logsUrl(app: AppId, environment: Environment) {
  return exploreUrl(`{stack="${stackOf(app, environment)}"}`, "now-1h");
}

export function errorLogsUrl(app: AppId, environment: Environment) {
  return exploreUrl(`{stack="${stackOf(app, environment)}", level=~"error|fatal"}`, "now-24h");
}

/** Grafana's log search, with a query filled in. */
function exploreUrl(expr: string, from: string) {
  const datasource = { type: "loki", uid: "loki" };
  const panes = {
    logs: {
      datasource: datasource.uid,
      queries: [{ refId: "A", expr, queryType: "range", datasource }],
      range: { from, to: "now" },
    },
  };
  return `${grafana}/explore?${new URLSearchParams({ schemaVersion: "1", panes: JSON.stringify(panes) })}`;
}
