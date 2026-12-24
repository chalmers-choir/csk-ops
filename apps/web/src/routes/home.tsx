import type { AppStatus, Deployment, EnvironmentStatus, Overview } from "@csk-ops/shared/overview";
import { apps, environmentNames } from "@csk-ops/shared/targets";
import { Link } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import { State, WaitingToMerge } from "../ui/state";
import { Time } from "../ui/time";
import {
  deploymentName,
  deploymentStateNames,
  featureName,
  headline,
  isUpdating,
  shortVersion,
  stateNames,
} from "../words";
import { WithOverview } from "./with-overview";

export function Home() {
  return <WithOverview>{(overview) => <Content overview={overview} />}</WithOverview>;
}

function Content({ overview }: { overview: Overview }) {
  const { good, text } = headline(overview.apps);
  const waiting = overview.deployments.filter(({ state }) => state === "waiting");
  const finished = overview.deployments.filter(({ state }) => state !== "waiting").slice(0, 8);

  return (
    <div className="space-y-8">
      <div>
        <h1 className={`text-2xl font-semibold tracking-tight text-balance sm:text-3xl ${good ? "" : "text-bad"}`}>
          {text}
        </h1>
        <p className="mt-1 text-sm text-quiet">
          Checked <Time at={overview.checkedAt} />
        </p>
      </div>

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
                  Waits for someone to merge it, since <Time at={deployment.at} />
                </span>
              </span>
              <ChevronRight aria-hidden className="size-4 shrink-0 text-quiet" />
            </a>
          ))}
        </section>
      )}

      <section aria-label="Apps" className="space-y-3">
        {overview.apps.map((app) => (
          <AppCard key={app.id} app={app} />
        ))}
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
                <State state={deployment.state}>{deploymentStateNames[deployment.state]}</State>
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

function AppCard({ app }: { app: AppStatus }) {
  return (
    <article className="card relative p-4 hover:border-quiet/60 sm:flex sm:items-center">
      <h2 className="flex items-center font-semibold sm:w-36">
        {/* The link covers the whole card. */}
        <Link to="/$app" params={{ app: app.id }} className="after:absolute after:inset-0 after:rounded-xl">
          {app.name}
        </Link>
        <ChevronRight aria-hidden className="ml-auto size-4 text-quiet sm:hidden" />
      </h2>
      <dl className="mt-3 grid flex-1 grid-cols-3 gap-3 sm:mt-0">
        {app.environments.map((status) => (
          <div key={status.environment} className="min-w-0">
            <dt className="text-xs text-quiet">{environmentNames[status.environment]}</dt>
            <dd className="mt-1">
              <EnvironmentSummary status={status} />
            </dd>
          </div>
        ))}
      </dl>
    </article>
  );
}

function EnvironmentSummary({ status }: { status: EnvironmentStatus }) {
  const failed = status.features.filter(({ state }) => state === "failed").map(({ feature }) => featureName(feature));
  return (
    <>
      <State state={status.state}>
        {status.state === "failing"
          ? `${failed.join(", ")} ${failed.length > 1 ? "fail" : "fails"}`
          : stateNames[status.state]}
      </State>
      <p className="mt-0.5 text-sm break-words tabular-nums">
        {status.version ? shortVersion(status.version) : <span className="text-quiet">Version unknown</span>}
        {isUpdating(status) && (
          <span className="block text-info">{shortVersion(status.wantedVersion!)} on its way</span>
        )}
      </p>
    </>
  );
}
