import {
  intentIdPattern,
  type ExecutionAnswer,
  type MaintenanceIntent,
  type MaintenanceTarget,
} from "@csk-ops/shared/maintenance";
import { apps, environments, environmentNames, type AppId, type Environment } from "@csk-ops/shared/targets";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import {
  cancelMaintenance,
  executeMaintenance,
  maintenanceCatalogQuery,
  maintenanceIntentQuery,
  overviewQuery,
  prepareMaintenance,
  runtimeQuery,
} from "../api";
import { canReadDiagnostics } from "../words";
import { Time } from "./time";

const appName = (app: AppId) => apps.find(({ id }) => id === app)!.name;

type Finished = { target: MaintenanceTarget; answer: ExecutionAnswer };

function initialIntentId() {
  const id = window.location.hash.slice(1);
  return intentIdPattern.test(id) ? id : undefined;
}

export function MaintenanceOperator() {
  const client = useQueryClient();
  const runtime = useQuery(runtimeQuery);
  const overview = useQuery(overviewQuery);
  const [app, setApp] = useState<AppId>(apps[0].id);
  const [chosenTier, setTier] = useState<Environment>();
  const [intentId, setIntentId] = useState(initialIntentId);
  const [problem, setProblem] = useState(
    window.location.hash === "#authorization-failed" ? "GitHub authorization failed. Prepare the command again." : "",
  );
  const [busy, setBusy] = useState(false);
  const [finished, setFinished] = useState<Finished>();
  const tiers = environments.filter((tier) => canReadDiagnostics(runtime.data?.environment, tier));
  const tier = chosenTier && tiers.includes(chosenTier) ? chosenTier : tiers[0];
  const target = overview.data?.apps
    .find(({ id }) => id === app)
    ?.environments.find((status) => status.environment === tier);
  const version =
    !overview.isError && target && !target.versionFromLogs && !target.versionFromDiagnostics && target.state !== "down"
      ? target.version
      : undefined;
  const catalog = useQuery({
    ...maintenanceCatalogQuery(app, tier ?? "staging", version),
    enabled: Boolean(tier && version) && !intentId,
  });
  const intent = useQuery({ ...maintenanceIntentQuery(intentId ?? ""), enabled: Boolean(intentId) });
  const current =
    catalog.data?.state === "available" && !catalog.isError && catalog.data.catalog.runtime.version === version
      ? catalog.data.catalog
      : undefined;

  function selectIntent(id?: string) {
    setIntentId(id);
    const url = window.location.pathname + window.location.search + (id ? "#" + id : "");
    window.history.replaceState(window.history.state, "", url);
  }

  async function prepare(command: NonNullable<typeof current>["commands"][number]) {
    if (!tier || !version || busy) return;
    setProblem("");
    setFinished(undefined);
    setBusy(true);
    try {
      const prepared = await prepareMaintenance({
        app,
        environment: tier,
        expectedVersion: version,
        commandId: command.id,
      });
      client.setQueryData(maintenanceIntentQuery(prepared.id).queryKey, prepared);
      selectIntent(prepared.id);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : "Could not prepare this command.");
      await client.invalidateQueries({ queryKey: maintenanceCatalogQuery(app, tier, version).queryKey });
    } finally {
      setBusy(false);
    }
  }

  async function confirm(prepared: MaintenanceIntent) {
    if (busy || prepared.state !== "ready") return;
    setBusy(true);
    setProblem("");
    let answer: ExecutionAnswer;
    try {
      answer = await executeMaintenance(prepared.id);
    } catch {
      // The browser may have lost the reply after dispatch. Never retry automatically.
      answer = { state: "unknown", requestId: prepared.id };
    }
    setFinished({ target: prepared, answer });
    setApp(prepared.app);
    setTier(prepared.environment);
    selectIntent();
    client.removeQueries({ queryKey: maintenanceIntentQuery(prepared.id).queryKey });
    // Counts are refreshed after an explicit action only. Never prefetch bucket inventory or writes.
    await Promise.all([
      client.invalidateQueries({ queryKey: ["diagnostics", prepared.app, prepared.environment, "storage"] }),
      client.invalidateQueries({ queryKey: ["maintenance-catalog", prepared.app, prepared.environment] }),
    ]);
    setBusy(false);
  }

  async function cancel() {
    if (busy || !intentId) return;
    setBusy(true);
    try {
      await cancelMaintenance(intentId);
    } catch {
      // No execution was requested; the unused authorization expires shortly on the server.
    } finally {
      client.removeQueries({ queryKey: maintenanceIntentQuery(intentId).queryKey });
      selectIntent();
      setBusy(false);
    }
  }

  return (
    <>
      <p className="text-sm text-quiet">
        Commands belong to each app, and only this Ops deployment's permitted environments are available.
      </p>
      {problem && (
        <p role="alert" className="card p-4 text-sm text-warn">
          {problem}
        </p>
      )}
      {finished && <Result target={finished.target} answer={finished.answer} />}
      {intentId ? (
        intent.data ? (
          <Confirmation intent={intent.data} busy={busy || intent.isFetching} cancel={cancel} confirm={confirm} />
        ) : (
          <section className="card p-4 sm:p-5">
            <p className="text-sm text-quiet">
              {intent.isError ? "Confirmation expired or unavailable. Prepare again." : "Loading confirmation…"}
            </p>
            {intent.isError && (
              <button type="button" className="text-link mt-3 min-h-11 text-sm" onClick={cancel}>
                Start again
              </button>
            )}
          </section>
        )
      ) : (
        <section className="card p-4 sm:p-5" aria-label="Maintenance command catalog">
          <h2 className="font-semibold">Application and environment</h2>
          {runtime.isPending ? (
            <p className="mt-3 text-sm text-quiet">Loading environments…</p>
          ) : !tier ? (
            <p className="mt-3 text-sm text-quiet">Remote maintenance is not configured for this environment.</p>
          ) : (
            <>
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                <div className="text-sm">
                  <label htmlFor="maintenance-app">Application</label>
                  <select
                    id="maintenance-app"
                    value={app}
                    onChange={(event) => {
                      setApp(event.target.value as AppId);
                      setProblem("");
                    }}
                    disabled={busy}
                    className="mt-1 block min-h-11 w-full rounded-lg border bg-card p-2"
                  >
                    {apps.map(({ id, name }) => (
                      <option key={id} value={id}>
                        {name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="text-sm">
                  <label htmlFor="maintenance-environment">Environment</label>
                  <select
                    id="maintenance-environment"
                    value={tier}
                    onChange={(event) => {
                      setTier(event.target.value as Environment);
                      setProblem("");
                    }}
                    disabled={busy}
                    className="mt-1 block min-h-11 w-full rounded-lg border bg-card p-2"
                  >
                    {tiers.map((item) => (
                      <option key={item} value={item}>
                        {environmentNames[item]}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="mt-5 border-t pt-4">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="font-semibold">Available commands</h3>
                  <button
                    type="button"
                    className="text-link min-h-11 text-sm"
                    onClick={() => void catalog.refetch()}
                    disabled={busy || catalog.isFetching}
                  >
                    Refresh catalog
                  </button>
                </div>
                {!version ? (
                  <p className="text-sm text-warn">The serving version is unknown. Commands cannot run.</p>
                ) : catalog.isPending ? (
                  <p className="text-sm text-quiet">Loading commands…</p>
                ) : catalog.isError || catalog.data?.state !== "available" ? (
                  <p className="text-sm text-quiet">Remote commands are unavailable for this target.</p>
                ) : !current ? (
                  <p className="text-sm text-warn">
                    Catalog does not match the serving version. Refresh before preparing.
                  </p>
                ) : current.commands.length === 0 ? (
                  <p className="text-sm text-quiet">No supported remote commands are published by this app.</p>
                ) : (
                  <ul className="divide-y">
                    {current.commands.map((command) => (
                      <li key={command.id} className="py-3">
                        <p className="font-medium">{command.label}</p>
                        <p className="mt-1 text-sm text-quiet">
                          {command.group} · {command.change}
                        </p>
                        <button
                          type="button"
                          className="button mt-3 text-sm"
                          disabled={busy || catalog.isFetching}
                          onClick={() => void prepare(command)}
                        >
                          Prepare cleanup
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </>
          )}
        </section>
      )}
    </>
  );
}

function Confirmation({
  intent,
  busy,
  confirm,
  cancel,
}: {
  intent: MaintenanceIntent;
  busy: boolean;
  confirm(intent: MaintenanceIntent): Promise<void>;
  cancel(): Promise<void>;
}) {
  return (
    <section className="card space-y-4 p-4 sm:p-5" aria-label="Confirm maintenance command">
      <div>
        <h2 className="font-semibold">{intent.command.label}</h2>
        <p className="mt-1 text-sm font-medium">
          {appName(intent.app)} · {environmentNames[intent.environment]} · Version {intent.expectedVersion}
        </p>
      </div>
      <p className="text-sm">{intent.command.change}</p>
      <p className="text-sm text-warn">
        This changes stored data. Verify GitHub membership, then confirm explicitly. The permission and target are
        checked again before dispatch.
      </p>
      <p className="text-xs text-quiet">
        Confirmation expires at{" "}
        <time dateTime={intent.expiresAt}>
          {new Date(intent.expiresAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
        </time>
        .
      </p>
      <div className="flex flex-wrap items-center gap-3">
        {intent.state === "ready" ? (
          <button className="button" type="button" disabled={busy} onClick={() => void confirm(intent)}>
            Confirm and run cleanup
          </button>
        ) : intent.state === "needs-authorization" ? (
          <a className="button" href={`/api/auth/github/maintenance?intentId=${intent.id}`}>
            Verify with GitHub
          </a>
        ) : (
          <p className="text-sm text-warn">
            Authorization has already started. Cancel and prepare again if it did not finish.
          </p>
        )}
        <button type="button" className="text-link min-h-11 text-sm" disabled={busy} onClick={() => void cancel()}>
          Cancel
        </button>
      </div>
      {busy && intent.state === "ready" && (
        <p role="status" className="text-sm text-quiet">
          Waiting for the app. Do not retry.
        </p>
      )}
    </section>
  );
}

function Result({ target, answer }: Finished) {
  const report = answer.state === "reported" ? answer.report : undefined;
  const unknown = answer.state === "unknown" || report?.outcome === "unknown";
  return (
    <section className="card space-y-2 p-4 sm:p-5" aria-label="Maintenance result">
      <h2 className="font-semibold">Cleanup result</h2>
      <p className="text-sm">
        {appName(target.app)} · {environmentNames[target.environment]} · Version {target.expectedVersion}
      </p>
      {unknown ? (
        <p role="alert" className="text-sm text-warn">
          Outcome unknown. The command may have run; check storage diagnostics and logs before considering another
          operation. It was not retried.
        </p>
      ) : answer.state === "not-sent" ? (
        <p role="alert" className="text-sm text-warn">
          Command not sent:{" "}
          {answer.reason === "grant-unavailable"
            ? "service permission unavailable"
            : answer.reason === "confirmation-expired"
              ? "authorization expired"
              : "target or command changed"}
          .
        </p>
      ) : answer.state === "rejected" ? (
        <p role="alert" className="text-sm text-warn">
          The app rejected the command ({answer.reason}). It was not retried.
        </p>
      ) : (
        <>
          <p role="status" className="text-sm">
            Outcome: {report!.outcome}
          </p>
          {report?.values && (
            <dl className="divide-y text-sm">
              {Object.entries(report.values).map(([name, count]) => (
                <div key={name} className="flex justify-between py-2">
                  <dt>
                    {(
                      {
                        deleted: "Deleted files",
                        failed: "Failed deletions",
                        detached: "Detached references",
                      } as Record<string, string>
                    )[name] ?? name}
                  </dt>
                  <dd className="tabular-nums">
                    {count === null ? "Unknown" : typeof count === "boolean" ? (count ? "Yes" : "No") : count}
                  </dd>
                </div>
              ))}
            </dl>
          )}
          {report && (
            <p className="text-xs text-quiet">
              Reported <Time at={report.reportedAt} />
            </p>
          )}
        </>
      )}
      <p className="break-all text-xs text-quiet">
        Request {report?.requestId ?? (answer.state !== "reported" ? answer.requestId : "")}
      </p>
    </section>
  );
}
