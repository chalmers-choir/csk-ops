import type { Overview, SourceName } from "@csk-ops/shared/overview";
import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { overviewQuery } from "../api";

const sourceProblems: Record<SourceName, string> = {
  logs: "The logs don't answer, so this may miss that a feature fails.",
  github: "GitHub doesn't answer, so releases and deployments may be old or missing.",
};

/** Shows the latest answer, also when a newer one can't be fetched, and says what is wrong with it. */
export function WithOverview({ children }: { children: (overview: Overview, stale: boolean) => ReactNode }) {
  const { data, isError } = useQuery(overviewQuery);
  if (!data) {
    return (
      <section role="status" className="space-y-4">
        <p className="text-sm text-quiet">
          {isError ? "Couldn't check the apps. Trying again soon." : "Checking the apps…"}
        </p>
        <div aria-hidden="true" className="card divide-y motion-safe:animate-pulse">
          {Array.from({ length: 5 }, (_, i) => (
            <div className="grid grid-cols-4 gap-3 p-4" key={i}>
              {Array.from({ length: 4 }, (_, j) => (
                <div key={j} className="h-8 rounded bg-line" />
              ))}
            </div>
          ))}
        </div>
      </section>
    );
  }
  const problems = [
    ...(isError ? ["CSK Ops doesn't answer, so this is not up to date."] : []),
    ...data.failedSources.map((source) => sourceProblems[source]),
  ];
  return (
    <>
      {problems.map((problem) => (
        <p key={problem} role="status" className="card mb-3 border-warn/50 px-4 py-3 text-sm text-warn">
          {problem}
        </p>
      ))}
      {children(data, isError)}
    </>
  );
}
