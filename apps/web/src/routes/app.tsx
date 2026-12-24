import type { AppStatus, EnvironmentStatus, FeatureCheck } from "@csk-ops/shared/overview";
import { environmentNames, type AppId } from "@csk-ops/shared/targets";
import { Link, useParams } from "@tanstack/react-router";
import { ChevronLeft } from "lucide-react";
import { State } from "../ui/state";
import { Time } from "../ui/time";
import { featureName, featureStateNames, isUpdating, shortVersion, stateNames } from "../words";
import { WithOverview } from "./with-overview";

/** One app in every environment. */
export function AppPage() {
  const { app: id } = useParams({ from: "/$app" });
  return (
    <>
      <Link to="/" className="mb-4 inline-flex min-h-11 items-center gap-1 text-sm text-quiet hover:text-ink">
        <ChevronLeft aria-hidden className="size-4" /> All apps
      </Link>
      <WithOverview>
        {({ apps }) => {
          const app = apps.find((other) => other.id === id);
          return app ? <Content app={app} /> : <p>There is no app with that name.</p>;
        }}
      </WithOverview>
    </>
  );
}

function Content({ app }: { app: AppStatus }) {
  const { latestRelease } = app;
  return (
    <>
      <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">{app.name}</h1>
      {latestRelease && (
        <p className="mt-1 text-sm text-quiet">
          Latest release{" "}
          <a href={latestRelease.url} className="text-link">
            {latestRelease.version}
          </a>
          , <Time at={latestRelease.publishedAt} />
        </p>
      )}
      <div className="mt-6 grid items-start gap-4 lg:grid-cols-3">
        {app.environments.map((status) => (
          <EnvironmentCard key={status.environment} app={app.id} status={status} />
        ))}
      </div>
    </>
  );
}

function EnvironmentCard({ app, status }: { app: AppId; status: EnvironmentStatus }) {
  return (
    <section className="card p-4">
      <div className="flex items-start justify-between gap-3">
        <h2 className="font-semibold">{environmentNames[status.environment]}</h2>
        <State state={status.state}>{stateNames[status.state]}</State>
      </div>
      <p className="mt-1 text-sm text-quiet">
        {status.version ? `Version ${shortVersion(status.version)}` : "Version unknown"}
        {isUpdating(status) && `, ${shortVersion(status.wantedVersion!)} on its way`}
      </p>

      {status.features.length > 0 ? (
        <ul className="mt-3 divide-y border-y">
          {status.features.map((check) => (
            <Feature key={check.feature} check={check} />
          ))}
        </ul>
      ) : (
        <p className="mt-3 border-y py-3 text-sm text-quiet">No features have been checked in the last 11 minutes.</p>
      )}

      <p className="mt-2 flex gap-5 text-sm">
        <a href={status.address} className="text-link inline-flex min-h-11 items-center">
          Open
        </a>
        <a href={logsUrl(app, status)} className="text-link inline-flex min-h-11 items-center">
          Logs in Grafana
        </a>
      </p>
    </section>
  );
}

function Feature({ check }: { check: FeatureCheck }) {
  return (
    <li className="flex items-start justify-between gap-3 py-2 text-sm">
      <span>
        {featureName(check.feature)}
        {check.state === "failed" && check.reason && <code className="block text-xs text-quiet">{check.reason}</code>}
      </span>
      <State state={check.state}>{featureStateNames[check.state]}</State>
    </li>
  );
}

function logsUrl(app: AppId, { environment }: EnvironmentStatus) {
  const search = new URLSearchParams({ "var-app": app, "var-environment": environment });
  return `https://grafana.chalmerssangkor.se/d/csk-apps?${search}`;
}
