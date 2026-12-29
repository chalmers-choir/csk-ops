import type { OperatorTool } from "@csk-ops/shared/overview";

/** Independent infrastructure tools. Only return these links to an operator session. */
export const operatorTools: OperatorTool[] = [
  {
    name: "Grafana",
    url: "https://grafana.chalmerssangkor.se",
    description: "Logs, requests, errors and response times across all environments.",
  },
  {
    name: "Mailpit",
    url: "https://mailpit.chalmerssangkor.se",
    description: "Captured test emails from staging and DEV.",
  },
  {
    name: "Drizzle Gateway: staging and DEV",
    url: "https://staging-db.chalmerssangkor.se",
    description: "Shared non-production database page.",
    onDemand: true,
  },
  {
    name: "Drizzle Gateway: production",
    url: "https://db.chalmerssangkor.se",
    description: "Production database page with a separately authorized read-only browser role.",
    onDemand: true,
  },
];
