import type { AppStatus, EnvironmentStatus, FeatureCheck } from "@csk-ops/shared/overview";
import { environmentNames, type AppId } from "@csk-ops/shared/targets";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation, useParams } from "@tanstack/react-router";
import { ChevronLeft, RefreshCw } from "lucide-react";
import { overviewQuery, reloadFeatures, runtimeQuery, sessionQuery } from "../api";
import { errorLogsUrl, graphsUrl, logsUrl } from "../grafana";
import { StorageDiagnostics } from "../ui/diagnostics";
import { State } from "../ui/state";
import { Time } from "../ui/time";
import {
  canReadDiagnostics,
  featureName,
  featureSourceMessage,
  featureStateNames,
  featureStatusMessage,
  isUpdating,
  publicHealthMessage,
  shortVersion,
  stateNames,
} from "../words";
import { WithOverview } from "./with-overview";

/** One environment at a time; alert links select it using the existing hash. */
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
  const runtimeQueryResult = useQuery(runtimeQuery);
  const runtime = runtimeQueryResult.data?.environment;
  const selected = selectEnvironment(app.environments, hash, runtime);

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
      <nav aria-label="Environment" className="mt-6 grid grid-cols-3 gap-2">
        {app.environments.map((status) => (
          <Link
            key={status.environment}
            to="/$app"
            params={{ app: app.id }}
            hash={status.environment}
            hashScrollIntoView={false}
            activeOptions={{ exact: true, includeHash: true }}
            aria-current={selected?.environment === status.environment ? "page" : undefined}
            className={`card min-w-0 p-3 text-sm hover:border-accent ${selected?.environment === status.environment ? "border-accent ring-1 ring-accent" : ""}`}
          >
            <span className="block font-semibold">{environmentNames[status.environment]}</span>
            <span className="mt-1 block">
              <State state={stale ? "unknown" : status.state}>{stateNames[status.state]}</State>
            </span>
          </Link>
        ))}
      </nav>
      {runtimeQueryResult.isPending && !hash ? (
        <p role="status" className="card mt-4 p-4 text-sm text-quiet">
          Loading environment…
        </p>
      ) : selected ? (
        <EnvironmentCard
          key={`${app.id}/${selected.environment}`}
          app={app.id}
          status={selected}
          stale={stale}
          viewer={viewer}
        />
      ) : (
        <p className="mt-6 text-quiet">No environment status is available.</p>
      )}
    </>
  );
}

function selectEnvironment(statuses: EnvironmentStatus[], hash: string, runtime: string | undefined) {
  const preferred = runtime === "local" ? "development" : (runtime ?? "production");
  return (
    statuses.find((status) => status.environment === hash) ??
    statuses.find((status) => status.environment === preferred) ??
    statuses[0]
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
  const runtime = useQuery(runtimeQuery).data?.environment;
  const diagnosticsConfigured =
    status.featureSource?.state !== "unconfigured" && canReadDiagnostics(runtime, status.environment);
  const queryClient = useQueryClient();
  const reload = useMutation({
    mutationFn: () => reloadFeatures(app, status.environment),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: overviewQuery.queryKey }),
  });
  const grafanaNote = viewer ? `${status.environment}-grafana-note` : undefined;
  const { features: checks, state } = status;
  const direct = status.featureSource?.state === "fresh";
  return (
    <div id={status.environment} className="mt-4 grid items-start gap-4 lg:grid-cols-2">
      <section className="card p-4 sm:p-5">
        <div className="flex items-start justify-between gap-3">
          <h2 className="font-semibold">{environmentNames[status.environment]}</h2>
          <State state={stale ? "unknown" : state}>
            {stale ? `Last known: ${stateNames[state]}` : stateNames[state]}
          </State>
        </div>
        <p className="mt-1 text-sm text-quiet">
          {status.version
            ? `${stale || status.versionFromLogs ? "Last reported version" : status.versionFromDiagnostics ? "Diagnostic version" : "Version"} ${shortVersion(status.version)}`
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
        {status.publicHealth && (
          <p className="mt-4 flex items-start justify-between gap-3 border-t pt-4 text-sm">
            <span>Public reachability</span>
            <span
              className={
                stale ||
                !status.publicHealth.ok ||
                (status.versionFromDiagnostics && status.version !== status.publicHealth.version)
                  ? "text-warn"
                  : "text-quiet"
              }
            >
              {stale && "Last known: "}
              {publicHealthMessage(status)}
            </span>
          </p>
        )}
        <div className="mt-6 flex items-center justify-between gap-2 border-t pt-3">
          <h3 className="font-semibold">Feature health</h3>
          {!viewer && diagnosticsConfigured && (
            <button
              type="button"
              className="text-link inline-flex min-h-11 items-center gap-2 text-sm disabled:opacity-50"
              disabled={reload.isPending}
              onClick={() => reload.mutate()}
            >
              <RefreshCw aria-hidden className={`size-4 ${reload.isPending ? "motion-safe:animate-spin" : ""}`} />
              {reload.isPending ? "Reloading…" : "Reload"}
            </button>
          )}
        </div>
        {!viewer && diagnosticsConfigured && (reload.isPending || reload.isError || reload.data) && (
          <p role="status" className="mt-1 text-xs text-quiet">
            {reload.isPending
              ? "Requesting this app's checks…"
              : reload.isError
                ? "Couldn't reload feature checks."
                : reload.data?.state === "fresh"
                  ? reload.data.reused
                    ? "Recent collection reused; cached observations may be reused."
                    : "Checks collected; cached observations may be reused."
                  : "No fresh feature report was received."}
          </p>
        )}
        <FeatureSource source={status.featureSource} />
        {featureStatusMessage(status) && <p className="mt-3 text-sm text-warn">{featureStatusMessage(status)}</p>}
        {checks.length > 0 && (
          <ul className="mt-3 divide-y border-y" aria-label="Feature health">
            {checks.map((check) => (
              <Feature
                key={check.feature}
                check={check}
                observed={direct}
                stale={stale || status.featureStatus === "unavailable"}
              />
            ))}
          </ul>
        )}
        {!direct && Boolean(status.previousFeatures?.length) && (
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
        {viewer && (
          <p id={grafanaNote} className="text-xs text-quiet">
            Grafana logs and graphs require infrastructure sign-in.
          </p>
        )}
      </section>
      <section className="card p-4 sm:p-5" aria-label="Storage diagnostics">
        <h3 className="font-semibold">Storage diagnostics</h3>
        {viewer ? (
          <p className="mt-3 text-sm text-quiet">
            Read-only viewer access. Sign in with GitHub as an operator for technical diagnostics.
          </p>
        ) : !diagnosticsConfigured ? (
          <p className="mt-3 text-sm text-quiet">Not configured for this environment.</p>
        ) : (
          <StorageDiagnostics
            app={app}
            environment={status.environment}
            version={!stale && !status.versionFromLogs ? status.version : undefined}
          />
        )}
      </section>
    </div>
  );
}

function FeatureSource({ source }: { source: EnvironmentStatus["featureSource"] }) {
  if (source?.state === "fresh")
    return (
      <p className="mt-3 text-xs text-quiet">
        Direct API · collected {source.checkedAt && <Time at={source.checkedAt} />}
      </p>
    );
  return (
    <p className={source && source.state !== "unconfigured" ? "mt-3 text-xs text-warn" : "mt-3 text-xs text-quiet"}>
      {featureSourceMessage(source)}; showing Loki feature reports.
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
