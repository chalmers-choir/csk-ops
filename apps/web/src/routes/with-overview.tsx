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
      <p role="status" className="py-24 text-center text-quiet">
        {isError ? "Couldn't check the apps. Trying again soon." : "Checking the apps…"}
      </p>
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
