import { useQuery } from "@tanstack/react-query";
import { sessionQuery } from "../api";
import { OperatorTools } from "../ui/operator-tools";
import { Time } from "../ui/time";
import { WithOverview } from "./with-overview";

export function Infrastructure() {
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Infrastructure</h1>
      <p className="text-sm text-quiet">
        Status of the sources Ops uses. These are not direct checks of the underlying infrastructure services.
      </p>
      <WithOverview>
        {(overview, stale) => (
          <section className="card p-4 sm:p-5">
            <h2 className="font-semibold">Monitoring sources</h2>
            <p className="mt-1 text-sm text-quiet">
              Last snapshot <Time at={overview.checkedAt} />
            </p>
            <dl className="mt-4 divide-y">
              {(["logs", "github"] as const).map((source) => (
                <div key={source} className="flex justify-between gap-2 py-3 text-sm">
                  <dt>{source === "logs" ? "Loki logs" : "GitHub deployments and releases"}</dt>
                  <dd className={stale || overview.failedSources.includes(source) ? "text-warn" : "text-good"}>
                    {stale
                      ? "Last known"
                      : overview.failedSources.includes(source)
                        ? "Unavailable or stale"
                        : "Available"}
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        )}
      </WithOverview>
    </div>
  );
}

export function Tools() {
  const operator = useQuery(sessionQuery).data?.role === "operator";
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Tools</h1>
      {operator ? <OperatorTools /> : <ReadOnly />}
    </div>
  );
}

export function Maintenance() {
  const operator = useQuery(sessionQuery).data?.role === "operator";
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Maintenance</h1>
      {operator ? (
        <section className="card p-4 sm:p-5">
          <h2 className="font-semibold">Remote maintenance is not available</h2>
          <p className="mt-2 text-sm text-quiet">
            Ops currently reads status and technical diagnostics only. App-owned command discovery and execution are not
            yet implemented here. No app data can be changed from this page.
          </p>
          <a
            className="text-link mt-3 inline-flex min-h-11 items-center text-sm"
            href="https://github.com/chalmers-choir/csk-infra/blob/main/docs/troubleshooting.md"
          >
            Troubleshooting guide
          </a>
        </section>
      ) : (
        <ReadOnly />
      )}
    </div>
  );
}

function ReadOnly() {
  return (
    <p className="card p-4 text-sm text-quiet">
      Read-only viewer access. These features require GitHub operator sign-in.
    </p>
  );
}
