import {
  intentIdPattern,
  mayHaveChangedDiagnostics,
  type ExecutionAnswer,
  type MaintenanceIntent,
  type MaintenanceTarget,
} from "@csk-ops/shared/maintenance";
import { apps, environments, environmentNames, type AppId, type Environment } from "@csk-ops/shared/targets";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check } from "lucide-react";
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
import { canReadDiagnostics, shortVersion, verifiedMaintenanceVersion } from "../words";
import { Metric } from "./diagnostics";
import { Time } from "./time";

type Finished = { target: MaintenanceIntent; answer: ExecutionAnswer };

function TargetName({ app, environment, expectedVersion }: MaintenanceTarget) {
  return (
    <p className="text-sm">
      {apps.find(({ id }) => id === app)!.name} · {environmentNames[environment]} · Version {expectedVersion}
    </p>
  );
}

export function MaintenanceOperator() {
  const client = useQueryClient();
  const runtime = useQuery(runtimeQuery);
  const overview = useQuery(overviewQuery);
  const [selection, setSelection] = useState<string>();
  const [intentId, setIntentId] = useState(() => {
    const id = window.location.hash.slice(1);
    return intentIdPattern.test(id) ? id : undefined;
  });
  const [problem, setProblem] = useState(
    window.location.hash === "#authorization-failed" ? "GitHub authorization failed. Prepare the command again." : "",
  );
  const [busy, setBusy] = useState(false);
  const [finished, setFinished] = useState<Finished>();
  const tiers = environments.filter((tier) => canReadDiagnostics(runtime.data?.environment, tier));
  const targets = tiers.flatMap((tier) => apps.map(({ id }) => ({ key: id + "/" + tier, app: id, tier })));
  const selected = targets.find(({ key }) => key === selection) ?? targets[0];
  const { app = apps[0].id, tier } = selected ?? {};
  const status = overview.data?.apps
    .find(({ id }) => id === app)
    ?.environments.find((item) => item.environment === tier);
  const version = overview.isError ? undefined : verifiedMaintenanceVersion(status, overview.data?.checkedAt);
  const catalog = useQuery({
    ...maintenanceCatalogQuery(app, tier ?? "staging", version),
    enabled: Boolean(tier && version) && !intentId,
  });
  const intent = useQuery({ ...maintenanceIntentQuery(intentId ?? ""), enabled: Boolean(intentId) });
  const available = !catalog.isError && catalog.data?.state === "available" ? catalog.data.catalog : undefined;
  const commands = available?.runtime.version === version ? (available?.commands ?? []) : [];

  async function operation(work: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setProblem("");
    try {
      await work();
    } finally {
      setBusy(false);
    }
  }

  function prepare(commandId: string) {
    if (!tier || !version) return;
    void operation(async () => {
      setFinished(undefined);
      try {
        const prepared = await prepareMaintenance({
          app,
          environment: tier,
          expectedVersion: version,
          commandId,
        });
        // Preparing never writes to the app. Continue straight to GitHub, then show the explicit confirmation.
        window.location.assign(`/api/auth/github/maintenance?intentId=${prepared.id}`);
      } catch (error) {
        setProblem(error instanceof Error ? error.message : "Could not prepare this command.");
        await catalog.refetch();
      }
    });
  }

  function clearIntent(id: string) {
    setIntentId(undefined);
    window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
    client.removeQueries({ queryKey: maintenanceIntentQuery(id).queryKey });
  }

  function confirm(prepared: MaintenanceIntent) {
    if (prepared.state !== "ready") return;
    void operation(async () => {
      // The reply could be lost after dispatch; never retry this write.
      const answer = await executeMaintenance(prepared.id).catch((): ExecutionAnswer => ({
        state: "unknown",
        requestId: prepared.id,
      }));
      setFinished({ target: prepared, answer });
      setSelection(prepared.app + "/" + prepared.environment);
      clearIntent(prepared.id);
      if (mayHaveChangedDiagnostics(prepared.command, answer)) {
        // Drop old snapshots, including explicit inventory, without starting any diagnostic requests.
        client.removeQueries({ queryKey: ["diagnostics", prepared.app, prepared.environment] });
        await client.invalidateQueries({
          queryKey: ["maintenance-catalog", prepared.app, prepared.environment],
          refetchType: "none",
        });
      }
    });
  }

  function cancel() {
    if (!intentId) return;
    void operation(async () => {
      // A failed cancellation does not execute anything; authorization expires on the server.
      await cancelMaintenance(intentId).catch(() => {});
      clearIntent(intentId);
    });
  }

  const catalogMessage = !version
    ? overview.isFetching
      ? "Checking the serving version…"
      : overview.isError
        ? "Could not refresh the serving version. Refresh status before preparing."
        : status?.publicHealth?.ok && status.version && status.publicHealth.version !== status.version
          ? "Public health and diagnostic versions disagree. Commands cannot run until they match."
          : "The serving version is unknown or stale. Commands cannot run."
    : catalog.isPending
      ? "Loading commands…"
      : !available
        ? "Remote commands are unavailable for this target."
        : available.runtime.version !== version
          ? "Catalog does not match the serving version. Refresh before preparing."
          : "No supported remote commands are published by this app.";

  return (
    <>
      {problem && (
        <p role="alert" className="card p-4 text-sm text-warn">
          {problem}
        </p>
      )}
      {finished && <Result {...finished} />}
      {intentId ? (
        intent.data ? (
          <Confirmation
            intent={intent.data}
            busy={busy || intent.isFetching}
            cancel={cancel}
            confirm={() => confirm(intent.data!)}
          />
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
        <section className="card space-y-4 p-4 sm:p-5" aria-label="Maintenance command catalog">
          {!tier ? (
            <p className="text-sm text-quiet">
              {runtime.isPending
                ? "Loading environments…"
                : "Remote maintenance is not configured for this environment."}
            </p>
          ) : (
            <>
              <TargetPicker
                app={app}
                tier={tier}
                tiers={tiers}
                disabled={busy}
                choose={(nextApp, nextTier) => {
                  setSelection(nextApp + "/" + nextTier);
                  setProblem("");
                }}
              />
              <div className="border-t pt-4">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <h3 className="font-semibold">Available commands</h3>
                    <p className="mt-1 text-xs text-quiet">
                      {apps.find(({ id }) => id === app)!.name} · {environmentNames[tier]}
                      {version && (
                        <>
                          {" "}
                          · <span title={version}>Version {shortVersion(version)}</span>
                        </>
                      )}
                    </p>
                  </div>
                  <button
                    type="button"
                    className="text-link min-h-11 shrink-0 text-sm"
                    onClick={() => void (version ? catalog.refetch() : overview.refetch())}
                    disabled={busy || catalog.isFetching || overview.isFetching}
                  >
                    {version ? "Refresh catalog" : "Refresh status"}
                  </button>
                </div>
                {commands.length ? (
                  commands.map((command) => (
                    <div key={command.id} className="space-y-2 border-t py-3">
                      <p className="font-medium">{command.label}</p>
                      <p className="text-sm text-quiet">
                        {command.group} ·{" "}
                        {command.effect === "read" ? "Read only" : command.destructive ? "Destructive" : "Changes data"}
                      </p>
                      {command.change && <p className="text-sm">{command.change}</p>}
                      <button
                        type="button"
                        className="button text-sm"
                        disabled={busy || catalog.isFetching}
                        onClick={() => prepare(command.id)}
                      >
                        Prepare with GitHub
                      </button>
                    </div>
                  ))
                ) : (
                  <p className="text-sm text-quiet">{catalogMessage}</p>
                )}
              </div>
            </>
          )}
        </section>
      )}
    </>
  );
}

function TargetPicker({
  app,
  tier,
  tiers,
  disabled,
  choose,
}: {
  app: AppId;
  tier: Environment;
  tiers: readonly Environment[];
  disabled: boolean;
  choose(nextApp: AppId, nextTier: Environment): void;
}) {
  return (
    <div className="space-y-4">
      <fieldset disabled={disabled} className="min-w-0">
        <legend className="mb-2 text-sm font-medium">Application</legend>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
          {apps.map(({ id, name }) => (
            <TargetOption
              key={id}
              group="maintenance-app"
              label={name}
              checked={app === id}
              choose={() => choose(id, tier)}
            />
          ))}
        </div>
      </fieldset>
      <fieldset disabled={disabled} className="min-w-0">
        <legend className="mb-2 text-sm font-medium">Environment</legend>
        <div className="flex flex-wrap gap-2">
          {tiers.map((environment) => (
            <TargetOption
              key={environment}
              group="maintenance-environment"
              label={environmentNames[environment]}
              checked={tier === environment}
              choose={() => choose(app, environment)}
            />
          ))}
        </div>
      </fieldset>
    </div>
  );
}

function TargetOption({
  group,
  label,
  checked,
  choose,
}: {
  group: string;
  label: string;
  checked: boolean;
  choose(): void;
}) {
  return (
    <label className="relative min-w-0 cursor-pointer">
      <input name={group} type="radio" checked={checked} onChange={choose} className="peer sr-only" />
      <span className="flex min-h-11 items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-sm font-medium peer-checked:border-accent peer-checked:bg-accent/10 peer-checked:text-accent peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent peer-disabled:cursor-not-allowed peer-disabled:opacity-60 hover:border-accent">
        {checked && <Check aria-hidden className="size-4 shrink-0" />}
        {label}
      </span>
    </label>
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
  confirm(): void;
  cancel(): void;
}) {
  return (
    <section className="card space-y-4 p-4 sm:p-5" aria-label="Confirm maintenance command">
      <h2 className="font-semibold">{intent.command.label}</h2>
      <TargetName {...intent} />
      {intent.command.change && <p className="text-sm">{intent.command.change}</p>}
      <p className="text-sm text-warn">
        {intent.command.destructive
          ? "This is destructive. "
          : intent.command.effect === "write"
            ? "This changes stored data. "
            : "Read-only command. "}
        The permission and target are checked again before dispatch.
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
          <button className="button" type="button" disabled={busy} onClick={confirm}>
            Confirm and run
          </button>
        ) : (
          <p className="text-sm text-warn">GitHub verification did not finish. Cancel and prepare again.</p>
        )}
        <button type="button" className="text-link min-h-11 text-sm" disabled={busy} onClick={cancel}>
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

const metricNames: Record<string, string> = {
  deleted: "Deleted files",
  failed: "Failed deletions",
  detached: "Detached references",
};
const notSentReasons = {
  "grant-unavailable": "service permission unavailable",
  "confirmation-expired": "authorization expired",
  "target-changed": "target or command changed",
};

function Result({ target, answer }: Finished) {
  const report = answer.state === "reported" ? answer.report : undefined;
  const warning =
    answer.state === "unknown" || report?.outcome === "unknown"
      ? "Outcome unknown. The command may have run; check diagnostics and logs before considering another operation. It was not retried."
      : answer.state === "not-sent"
        ? `Command not sent: ${notSentReasons[answer.reason]}.`
        : answer.state === "rejected"
          ? `The app rejected the command (${answer.reason}). It was not retried.`
          : undefined;
  return (
    <section className="card space-y-2 p-4 sm:p-5" aria-label="Maintenance result">
      <h2 className="font-semibold">{target.command.label} result</h2>
      <TargetName {...target} />
      {warning ? (
        <p role="alert" className="text-sm text-warn">
          {warning}
        </p>
      ) : (
        report && (
          <>
            <p role="status" className="text-sm">
              Outcome: {report.outcome}
            </p>
            <dl className="divide-y text-sm">
              {Object.entries(report.values ?? {}).map(([name, count]) => (
                <Metric
                  key={name}
                  name={metricNames[name] ?? name}
                  amount={typeof count === "boolean" ? (count ? "Yes" : "No") : count}
                />
              ))}
            </dl>
            <p className="text-xs text-quiet">
              Reported <Time at={report.reportedAt} />
            </p>
          </>
        )
      )}
      <p className="break-all text-xs text-quiet">
        Request {answer.state === "reported" ? answer.report.requestId : answer.requestId}
      </p>
    </section>
  );
}
