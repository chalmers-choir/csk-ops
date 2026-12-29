import type { DiagnosticAnswer, DiagnosticId, DiagnosticKind, StorageInventory } from "@csk-ops/shared/diagnostics";
import type { Environment } from "@csk-ops/shared/targets";
import { useQuery } from "@tanstack/react-query";
import { diagnosticsQuery } from "../api";
import { featureName, shortVersion } from "../words";
import { Time } from "./time";

function value<K extends DiagnosticKind>(answer: DiagnosticAnswer<K> | undefined) {
  return answer && "value" in answer ? answer.value : undefined;
}

function Source<K extends DiagnosticKind>({
  answer,
  failed,
  loading,
}: {
  answer: DiagnosticAnswer<K> | undefined;
  failed: boolean;
  loading: boolean;
}) {
  if (failed && answer && "value" in answer)
    return (
      <p className="text-sm text-warn">
        Browser read failed · last fetched <Time at={answer.fetchedAt} />
      </p>
    );
  if (failed || answer?.state === "unavailable") return <p className="text-sm text-warn">Source unavailable.</p>;
  if (answer?.state === "unconfigured")
    return <p className="text-sm text-quiet">Not configured for this environment.</p>;
  if (!answer || loading) return <p className="text-sm text-quiet">Loading…</p>;
  if ("value" in answer)
    return (
      <p className={answer.state === "stale" ? "text-xs text-warn" : "text-xs text-quiet"}>
        {answer.state === "stale" ? "Stale · last fetched " : "Direct API · fetched "}
        <Time at={answer.fetchedAt} /> · {shortVersion(answer.value.runtime.version)}
      </p>
    );
  return null;
}

function Metric({ name, amount }: { name: string; amount: number | string | null }) {
  return (
    <div className="flex justify-between gap-2 py-1 text-sm">
      <dt>{name}</dt>
      <dd className="tabular-nums">{amount === null ? "Unknown" : amount}</dd>
    </div>
  );
}
function bytes(value: number | null) {
  if (value === null) return null;
  if (value < 1024) return value + " B";
  const units = ["KiB", "MiB", "GiB", "TiB", "PiB"];
  let size = value / 1024,
    unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit++;
  }
  return `${size.toFixed(1)} ${units[unit]}`;
}
function InventoryMetrics({ v }: { v: StorageInventory }) {
  return (
    <dl className="divide-y">
      <Metric name="Total objects" amount={v.totalCount} />
      <Metric name="Total bytes" amount={bytes(v.totalBytes)} />
      {!v.inventoryComplete && (
        <>
          <Metric name="Observed objects" amount={v.observedCount} />
          <Metric name="Observed bytes" amount={bytes(v.observedBytes)} />
        </>
      )}
      <Metric name="Observed live" amount={`${v.observedLiveCount} · ${bytes(v.observedLiveBytes)}`} />
      <Metric name="Observed non-live" amount={`${v.observedNonLiveCount} · ${bytes(v.observedNonLiveBytes)}`} />
      <Metric name="Observed unmatched" amount={`${v.observedUnmatchedCount} · ${bytes(v.observedUnmatchedBytes)}`} />
      <Metric name="Observed unmanaged" amount={`${v.observedUnmanagedCount} · ${bytes(v.observedUnmanagedBytes)}`} />
    </dl>
  );
}

/** Technical data is fetched only for the GitHub operator's Klokkylen environment card. */
export function KlokkylenDiagnostics({ environment }: { environment: Environment }) {
  const features = useQuery({ ...diagnosticsQuery(environment, "feature-health"), refetchInterval: 30_000 });
  const configured = features.data?.state !== "unconfigured";
  const catalog = useQuery({ ...diagnosticsQuery(environment, "catalog"), enabled: configured });
  const descriptors = value<"catalog">(catalog.data)?.diagnostics ?? [];
  const available = (id: DiagnosticId) => descriptors.some((d) => d.id === id && d.environments.includes(environment));
  const storage = useQuery({
    ...diagnosticsQuery(environment, "storage"),
    enabled: available("storage"),
    refetchInterval: 30_000,
  });
  // Explicit operator action only; no polling, focus refresh or automatic mount scan.
  const inventory = useQuery({ ...diagnosticsQuery(environment, "storage-inventory"), enabled: false });
  const checks = value<"feature-health">(features.data)?.checks;
  const counts = value<"storage">(storage.data)?.result;
  const scan = value<"storage-inventory">(inventory.data)?.result;
  return (
    <section className="mt-3 border-t pt-3 space-y-3" aria-label="Technical diagnostics">
      <h3 className="font-medium">Technical diagnostics</h3>
      <Source answer={features.data} failed={features.isError} loading={features.isPending} />
      {checks && (
        <ul className="divide-y">
          {checks.length === 0 && <li className="text-sm text-quiet">No checks reported.</li>}
          {checks.map((check) => (
            <li key={check.feature} className="py-1 text-sm">
              <span className="font-medium">{featureName(check.feature)}</span> ·{" "}
              {check.state === "ok" ? "Works" : check.state === "off" ? "Off" : "Failed"}
              {check.reason && <span> ({check.reason})</span>}
              <span className="block text-xs text-quiet">
                Observed <Time at={check.checkedAt} />
              </span>
            </li>
          ))}
        </ul>
      )}
      {configured && (
        <div className="space-y-2">
          <h4 className="text-sm font-medium">Storage diagnostics</h4>
          {!available("storage") && !available("storage-inventory") && (
            <Source answer={catalog.data} failed={catalog.isError} loading={catalog.isPending} />
          )}
          {available("storage") && (
            <>
              <Source answer={storage.data} failed={storage.isError} loading={storage.isPending} />
              {counts?.state === "unavailable" && <p className="text-sm text-warn">Storage counts unavailable.</p>}
              {counts && "values" in counts && (
                <>
                  <p className="text-xs text-quiet">
                    {counts.state === "partial" ? "Partial · " : ""}Database counts observed{" "}
                    <Time at={counts.checkedAt} />
                  </p>
                  <dl className="divide-y">
                    <Metric name="Live files" amount={counts.values.liveCount} />
                    <Metric name="Non-live records" amount={counts.values.nonLiveCount} />
                    <Metric name="Awaiting eligibility" amount={counts.values.awaitingEligibilityCount} />
                    <Metric name="Eligible for cleanup" amount={counts.values.eligibleCount} />
                    <Metric name="Retry deferred" amount={counts.values.retryDeferredCount} />
                  </dl>
                  <p className="text-xs text-quiet">
                    Counts are database records, not bucket bytes; abandoned uploads are not separately identifiable.
                    Retry-deferred records are not a count of failed cleanup attempts.
                  </p>
                </>
              )}
            </>
          )}
          {available("storage-inventory") && (
            <>
              <button
                type="button"
                className="button text-sm disabled:opacity-50"
                disabled={inventory.isFetching}
                onClick={() => {
                  void inventory.refetch();
                }}
              >
                {inventory.isFetching ? "Reading bucket…" : "Read bucket inventory"}
              </button>
              <p className="text-xs text-quiet">
                Explicit bounded, read-only scan. Results may be partial; no object names or contents are returned to
                Ops.
              </p>
              {(inventory.data || inventory.isError || inventory.isFetching) && (
                <Source answer={inventory.data} failed={inventory.isError} loading={inventory.isFetching} />
              )}
              {scan?.state === "unavailable" && <p className="text-sm text-warn">Bucket inventory unavailable.</p>}
              {scan && "values" in scan && (
                <>
                  <p className="text-xs text-quiet">
                    {scan.state === "partial" ? "Partial inventory · " : "Inventory · "}Observed{" "}
                    <Time at={scan.checkedAt} />
                  </p>
                  <InventoryMetrics v={scan.values} />
                  <p className="text-xs text-quiet">
                    {scan.values.inventoryComplete
                      ? "Complete listing, not a verification of database references."
                      : "Observed subtotals only; bucket totals are unknown."}{" "}
                    Unmatched objects are not necessarily safe to delete.
                  </p>
                </>
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
}
