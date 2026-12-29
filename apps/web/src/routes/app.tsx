import type { DiagnosticAnswer } from "@csk-ops/shared/diagnostics";
import type { AppStatus, EnvironmentStatus, FeatureCheck } from "@csk-ops/shared/overview";
import { environmentNames, type AppId } from "@csk-ops/shared/targets";
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation, useParams } from "@tanstack/react-router";
import { ChevronLeft } from "lucide-react";
import { useEffect } from "react";
import { diagnosticsQuery, sessionQuery } from "../api";
import { directEnvironmentState, directFeatureChecks } from "../feature-evidence";
import { errorLogsUrl, graphsUrl, logsUrl } from "../grafana";
import { StorageDiagnostics } from "../ui/diagnostics";
import { State } from "../ui/state";
import { Time } from "../ui/time";
import { featureName, featureStateNames, featureStatusMessage, isUpdating, shortVersion, stateNames } from "../words";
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
        {({ apps }, stale) => {
          const app = apps.find((other) => other.id === id);
          return app ? <Content app={app} stale={stale} /> : <p>There is no app with that name.</p>;
        }}
      </WithOverview>
    </>
  );
}

function Content({ app, stale }: { app: AppStatus; stale: boolean }) {
  const { latestRelease } = app;
  const viewer = useQuery(sessionQuery).data?.role !== "operator";
  const { hash } = useLocation();
  // The browser can't jump there by itself, because the environments aren't on the page until they are fetched.
  useEffect(() => {
    if (hash) document.getElementById(hash)?.scrollIntoView();
  }, [hash]);

  return (
    <>
      <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">{app.name}</h1>
      {app.latestReleaseStatus === "unavailable" && (
        <p className="mt-1 text-sm text-warn">Latest release unavailable.</p>
      )}
      {latestRelease && (
        <p className="mt-1 text-sm text-quiet">
          {stale || app.latestReleaseStatus === "stale" ? "Last known release" : "Latest release"}{" "}
          <a href={latestRelease.url} className="text-link">
            {latestRelease.version}
          </a>
          , <Time at={latestRelease.publishedAt} />
        </p>
      )}
      <div className="mt-6 grid items-start gap-4 lg:grid-cols-3">
        {app.environments.map((status) => (
          <EnvironmentCard key={status.environment} app={app.id} status={status} stale={stale} viewer={viewer} />
        ))}
      </div>
    </>
  );
}

function EnvironmentCard({
  app,
  status,
  stale,
  viewer,
}: {
  app: AppId;
  status: EnvironmentStatus;
  stale: boolean;
  viewer: boolean;
}) {
  const grafanaNote = viewer ? `${status.environment}-grafana-note` : undefined;
  const direct = useQuery({
    ...diagnosticsQuery(app, status.environment, "feature-health"),
    enabled: !viewer,
    refetchInterval: 30_000,
  });
  const directChecks = viewer ? undefined : directFeatureChecks(app, status, direct.data, stale, direct.isError);
  const checks = directChecks ?? status.features;
  const state = directChecks ? directEnvironmentState(status, directChecks) : status.state;
  return (
    <section id={status.environment} className="card scroll-mt-4 p-4">
      <div className="flex items-start justify-between gap-3">
        <h2 className="font-semibold">{environmentNames[status.environment]}</h2>
        <State state={stale ? "unknown" : state}>
          {stale
            ? `Last known: ${stateNames[state]}`
            : !viewer && !directChecks
              ? `Loki: ${stateNames[state]}`
              : stateNames[state]}
        </State>
      </div>
      <p className="mt-1 text-sm text-quiet">
        {status.version
          ? `${stale || status.versionFromLogs ? "Last reported version" : "Version"} ${shortVersion(status.version)}`
          : "Version unknown"}
        {!stale && isUpdating(status) && `, ${shortVersion(status.wantedVersion!)} on its way`}
      </p>

      {status.wantedVersionStatus && (
        <p className="mt-1 text-sm text-warn">
          {status.wantedVersionStatus === "stale" && status.wantedVersion
            ? `Last known target: ${shortVersion(status.wantedVersion)}`
            : "Target version unavailable"}
        </p>
      )}
      {!viewer && <FeatureSource answer={direct.data} failed={direct.isError} direct={directChecks !== undefined} />}
      {!directChecks && featureStatusMessage(status) && (
        <p className="mt-3 text-sm text-warn">{featureStatusMessage(status)}</p>
      )}
      {directChecks?.length === 0 && <p className="mt-3 text-sm text-warn">No direct checks reported.</p>}
      {checks.length > 0 && (
        <ul className="mt-3 divide-y border-y" aria-label="Feature health">
          {checks.map((check) => (
            <Feature
              key={check.feature}
              check={check}
              observed={directChecks !== undefined}
              stale={!directChecks && (stale || status.featureStatus === "unavailable")}
            />
          ))}
        </ul>
      )}
      {!directChecks && Boolean(status.previousFeatures?.length) && (
        <section className="mt-3">
          <p className="text-sm font-medium text-quiet">Previous versions (not current)</p>
          <ul className="divide-y border-y">
            {status.previousFeatures?.map((check) => (
              <li key={check.feature} className="py-2 text-sm text-quiet">
                {featureName(check.feature)}: {featureStateNames[check.state]} ·{" "}
                {check.version && shortVersion(check.version)} · <Time at={check.checkedAt} />
              </li>
            ))}
          </ul>
        </section>
      )}

      {status.errorsStatus === "unavailable" && <p className="mt-3 text-sm text-warn">Error count unavailable.</p>}
      {status.errors !== undefined && (
        <p className="flex items-center justify-between gap-3 border-b py-2 text-sm">
          {stale || status.errorsStatus === "stale" ? "Last known error count" : "Errors in the last day"}
          {status.errors > 0 ? (
            <a
              href={errorLogsUrl(app, status.environment)}
              aria-describedby={grafanaNote}
              className="text-link font-medium tabular-nums"
            >
              {status.errors}
            </a>
          ) : (
            <span className="text-quiet">None</span>
          )}
        </p>
      )}

      <p className="mt-2 flex gap-5 text-sm">
        <a href={status.address} className="text-link inline-flex min-h-11 items-center">
          Open
        </a>
        <a
          href={logsUrl(app, status.environment)}
          aria-describedby={grafanaNote}
          className="text-link inline-flex min-h-11 items-center"
        >
          Logs
        </a>
        <a
          href={graphsUrl(app, status.environment)}
          aria-describedby={grafanaNote}
          className="text-link inline-flex min-h-11 items-center"
        >
          Graphs
        </a>
      </p>
      {!viewer && (
        <StorageDiagnostics
          app={app}
          environment={status.environment}
          version={!stale && !status.versionFromLogs ? status.version : undefined}
        />
      )}
      {viewer && (
        <p id={grafanaNote} className="text-xs text-quiet">
          Grafana logs and graphs require infrastructure sign-in.
        </p>
      )}
    </section>
  );
}

function FeatureSource({
  answer,
  failed,
  direct,
}: {
  answer: DiagnosticAnswer<"feature-health"> | undefined;
  failed: boolean;
  direct: boolean;
}) {
  if (direct && answer?.state === "fresh")
    return (
      <p className="mt-3 text-xs text-quiet">
        Direct API · fetched <Time at={answer.fetchedAt} />
      </p>
    );
  let problem;
  if (failed) problem = "Direct API request failed";
  else if (!answer) problem = "Reading direct API";
  else if (answer.state === "unconfigured") problem = "Direct API not configured";
  else if (answer.state === "unavailable") problem = "Direct API unavailable";
  else if (answer.state === "stale")
    problem = (
      <>
        Direct API stale · last fetched <Time at={answer.fetchedAt} />
      </>
    );
  else if (answer.state === "fresh")
    problem = (
      <>Direct API result is not verified for the running version ({shortVersion(answer.value.runtime.version)})</>
    );
  else problem = "Direct API unavailable";
  return (
    <p className={`mt-3 text-xs ${failed || (answer && answer.state !== "unconfigured") ? "text-warn" : "text-quiet"}`}>
      {problem}; showing Loki feature reports.
    </p>
  );
}

function Feature({ check, stale, observed }: { check: FeatureCheck; stale: boolean; observed: boolean }) {
  return (
    <li className="flex items-start justify-between gap-3 py-2 text-sm">
      <span>
        {featureName(check.feature)}
        {(stale || observed) && (
          <span className="block text-xs text-quiet">
            {observed && "Observed "}
            <Time at={check.checkedAt} />
          </span>
        )}
        {check.state === "failed" && check.reason && <code className="block text-xs text-quiet">{check.reason}</code>}
      </span>
      <State state={stale ? "unknown" : check.state}>
        {stale ? `Last known: ${featureStateNames[check.state]}` : featureStateNames[check.state]}
      </State>
    </li>
  );
}
