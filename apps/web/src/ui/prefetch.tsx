import type { Overview } from "@csk-ops/shared/overview";
import type { AppId, Environment } from "@csk-ops/shared/targets";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { diagnosticsQuery, maintenanceCatalogQuery, runtimeQuery } from "../api";
import { canReadDiagnostics } from "../words";

type Target = { id: AppId; environment: Environment; version: string };
const targetKey = ({ id, environment, version }: Target) => `${id}/${environment}/${version}`;

/** Warm each version's lightweight diagnostics once, with at most two background targets in flight.
 * The selected page uses the same React Query keys, so its request coalesces with this work. */
export function PrefetchDiagnostics({ overview, stale }: { overview: Overview | undefined; stale: boolean }) {
  const client = useQueryClient();
  const runtime = useQuery(runtimeQuery).data?.environment;
  const queue = useRef({ active: false, running: 0, targets: [] as Target[], warmed: new Set<string>() });
  useEffect(() => {
    const work = queue.current;
    work.active = true;
    work.targets =
      !overview || stale || !runtime
        ? []
        : overview.apps
            .flatMap(({ id, environments }) =>
              environments
                .filter(
                  (status) =>
                    status.featureSource?.state === "fresh" &&
                    status.version &&
                    !status.versionFromLogs &&
                    canReadDiagnostics(runtime, status.environment),
                )
                .map((status) => ({ id, environment: status.environment, version: status.version! })),
            )
            .sort((a, b) => Number(b.environment === runtime) - Number(a.environment === runtime));
    const worker = async () => {
      work.running++;
      try {
        while (work.active) {
          const target = work.targets.shift();
          if (!target) return;
          const { id, environment, version } = target;
          const key = targetKey(target);
          if (work.warmed.has(key)) continue;
          work.warmed.add(key);
          try {
            const catalog = await client.fetchQuery(diagnosticsQuery(id, environment, "catalog"));
            if (!work.active) return;
            if (
              catalog.state === "fresh" &&
              catalog.value.runtime.version === version &&
              catalog.value.diagnostics.some(
                (descriptor) => descriptor.id === "storage" && descriptor.environments.includes(environment),
              )
            ) {
              await client.prefetchQuery(diagnosticsQuery(id, environment, "storage"));
            }
            if (work.active) await client.prefetchQuery(maintenanceCatalogQuery(id, environment, version));
          } catch {
            // The selected page can retry; prefetch must not create a retry storm.
          }
        }
      } finally {
        work.running--;
      }
    };
    while (work.running < 2 && work.targets.some((target) => !work.warmed.has(targetKey(target)))) void worker();
    return () => {
      work.active = false;
    };
  }, [client, overview, runtime, stale]);
  return null;
}
