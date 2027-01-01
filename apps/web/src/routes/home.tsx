import type { AppStatus, Deployment, EnvironmentStatus, Overview } from "@csk-ops/shared/overview";
import { apps, environments, environmentNames } from "@csk-ops/shared/targets";
import { Link } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import { State, WaitingToMerge } from "../ui/state";
import { Time } from "../ui/time";
import {
  deploymentName,
  deploymentStateNames,
  featureName,
  featureStatusMessage,
  headline,
  isUpdating,
  shortVersion,
  stateNames,
} from "../words";
import { WithOverview } from "./with-overview";

export function Home() {
  return (
    <div className="space-y-8">
      <WithOverview>{(overview, stale) => <Content overview={overview} stale={stale} />}</WithOverview>
    </div>
  );
}

function Content({ overview, stale }: { overview: Overview; stale: boolean }) {
  const { good, text } = headline(overview.apps);
  const staleDeployments = stale || overview.deploymentsStatus === "stale";
  const waiting = overview.deployments.filter(({ state }) => state === "waiting");
  const finished = overview.deployments.filter(({ state }) => state !== "waiting").slice(0, 8);

  return (
    <div className="space-y-8">
      <div>
        <h1
          className={`text-2xl font-semibold tracking-tight text-balance sm:text-3xl ${good && !stale ? "" : "text-warn"}`}
        >
          {stale ? `Last known status: ${text}` : text}
        </h1>
        <p className="mt-1 text-sm text-quiet">
          Checked <Time at={overview.checkedAt} />
        </p>
      </div>

      {overview.deploymentsStatus && (
        <p role="status" className="text-sm text-warn">
          {overview.deploymentsStatus === "stale"
            ? "Showing last known deployments; GitHub has not confirmed them."
            : "Deployment status unavailable."}
        </p>
      )}
      {waiting.length > 0 && (
        <section aria-label="Releases that wait for a merge" className="card divide-y">
          {waiting.map((deployment) => (
            <a key={deployment.url} href={deployment.url} className="flex min-h-14 items-center gap-3 px-4 py-3">
              <WaitingToMerge />
              <span className="min-w-0 flex-1">
                <span className="font-medium">
                  {nameOf(deployment)} {deploymentName(deployment)}
                </span>{" "}
                <span className="block text-sm text-quiet">
                  {staleDeployments
                    ? "Last known: waiting for a merge, since "
                    : "Waits for someone to merge it, since "}
                  <Time at={deployment.at} />
                </span>
              </span>
              <ChevronRight aria-hidden className="size-4 shrink-0 text-quiet" />
            </a>
          ))}
        </section>
      )}

      <section aria-labelledby="applications-heading">
        <h2 id="applications-heading" className="mb-3 text-lg font-semibold">
          Applications
        </h2>
        <div className="card overflow-hidden">
          <table className="w-full table-fixed border-collapse text-left">
            <thead className="bg-page/70 text-xs text-quiet">
              <tr>
                <th scope="col" className="w-[22%] px-2 py-3 sm:px-4">
                  App
                </th>
                {environments.map((environment) => (
                  <th scope="col" key={environment} className="px-2 py-3 sm:px-4">
                    {environmentNames[environment]}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y">
              {overview.apps.map((app) => (
                <AppRow key={app.id} app={app} stale={stale} />
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <section aria-labelledby="incidents-heading">
        <h2 id="incidents-heading" className="mb-3 text-lg font-semibold">
          Incidents and warnings
        </h2>
        <Incidents apps={overview.apps} stale={stale} />
      </section>

      {finished.length > 0 && (
        <section>
          <h2 className="mb-3 text-lg font-semibold">Latest deployments</h2>
          <ul className="card divide-y">
            {finished.map((deployment) => (
              <li key={deployment.url} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 text-sm">
                <a href={deployment.url} className="mr-auto text-base font-medium hover:underline">
                  {nameOf(deployment)} {deploymentName(deployment)}
                </a>
                <State
                  state={staleDeployments ? "unknown" : deployment.state}
                  compact={!staleDeployments && (deployment.state === "checked" || deployment.state === "merged")}
                >
                  {staleDeployments
                    ? `Last known: ${deploymentStateNames[deployment.state]}`
                    : deploymentStateNames[deployment.state]}
                </State>
                <span className="text-quiet sm:w-28 sm:text-right">
                  <Time at={deployment.at} />
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

const nameOf = ({ app }: Deployment) => apps.find(({ id }) => id === app)!.name;

function AppRow({ app, stale }: { app: AppStatus; stale: boolean }) {
  return (
    <tr>
      <th scope="row" className="align-top px-2 py-3 text-xs sm:px-4 sm:text-sm">
        <Link
          to="/$app"
          params={{ app: app.id }}
          className="inline-flex min-h-11 items-start font-semibold hover:underline break-words"
        >
          {app.name}
        </Link>
      </th>
      {environments.map((environment) => {
        const status = app.environments.find((entry) => entry.environment === environment);
        return (
          <td key={environment} className="align-top border-l">
            {status ? (
              <Link
                to="/$app"
                params={{ app: app.id }}
                hash={environment}
                hashScrollIntoView={false}
                aria-label={`${app.name} ${environmentNames[environment]}: ${stale ? "Last known: " : ""}${stateNames[status.state]}`}
                className="block min-h-16 px-2 py-3 hover:bg-page sm:px-4"
              >
                <EnvironmentSummary status={status} stale={stale} />
              </Link>
            ) : (
              <p className="px-2 py-3 text-xs text-quiet sm:px-4">Unavailable</p>
            )}
          </td>
        );
      })}
    </tr>
  );
}

const compactStates = {
  works: "Works",
  failing: "Fails",
  waiting: "Domain wait",
  "no-reports": "No reports",
  unknown: "Unknown",
  down: "Down",
};

function EnvironmentSummary({ status, stale }: { status: EnvironmentStatus; stale: boolean }) {
  return (
    <>
      {!stale && (status.state === "works" || status.state === "down") ? (
        <State state={status.state} compact>
          {stateNames[status.state]}
        </State>
      ) : (
        <State state={stale ? "unknown" : status.state}>
          <span className="sm:hidden">
            {stale ? "Last: " : ""}
            {compactStates[status.state]}
          </span>
          <span className="hidden sm:inline">
            {stale ? `Last known: ${stateNames[status.state]}` : stateNames[status.state]}
          </span>
        </State>
      )}
      <p className="mt-1 text-xs break-words tabular-nums text-quiet">
        {status.version
          ? `${stale || status.versionFromLogs ? "Last: " : ""}${shortVersion(status.version)}`
          : "Version unknown"}
      </p>
      {status.wantedVersionStatus ? (
        <p className="mt-1 text-xs text-warn">
          {status.wantedVersionStatus === "stale" && status.wantedVersion
            ? `Target last known: ${shortVersion(status.wantedVersion)}`
            : "Target unavailable"}
        </p>
      ) : !stale && isUpdating(status) ? (
        <p className="mt-1 text-xs text-info">{shortVersion(status.wantedVersion!)} on its way</p>
      ) : null}
    </>
  );
}

function Incidents({ apps, stale }: { apps: AppStatus[]; stale: boolean }) {
  const incidents = apps.flatMap((app) =>
    app.environments.filter((status) => status.state !== "works").map((status) => ({ app, status })),
  );
  if (!incidents.length)
    return (
      <p className="card p-4 text-sm text-quiet">{stale ? "No last known incidents." : "No reported incidents."}</p>
    );
  return (
    <ul className="card divide-y">
      {incidents.map(({ app, status }) => {
        const failed = status.features
          .filter((feature) => feature.state === "failed")
          .map((feature) => featureName(feature.feature));
        return (
          <li key={app.id + status.environment}>
            <Link
              to="/$app"
              params={{ app: app.id }}
              hash={status.environment}
              hashScrollIntoView={false}
              className="flex min-h-14 items-start gap-3 p-4 hover:bg-page"
            >
              <div className="min-w-0 flex-1">
                <p className="font-medium">
                  {app.name} · {environmentNames[status.environment]}
                </p>
                {(failed.length > 0 || featureStatusMessage(status)) && (
                  <p className="mt-1 text-xs text-quiet">
                    {failed.length ? failed.join(", ") : featureStatusMessage(status)}
                  </p>
                )}
              </div>
              <State state={stale ? "unknown" : status.state}>
                {stale ? `Last known: ${stateNames[status.state]}` : stateNames[status.state]}
              </State>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
