import type { Deployment, EnvironmentState, FeatureCheck } from "@csk-ops/shared/overview";
import {
  CircleCheck,
  CircleDashed,
  CircleHelp,
  CircleMinus,
  CircleX,
  Clock,
  GitPullRequest,
  TriangleAlert,
  type LucideIcon,
} from "lucide-react";
import type { ReactNode } from "react";

type AnyState = EnvironmentState | FeatureCheck["state"] | Deployment["state"];

/** Always shown next to words, so nobody has to tell the colours apart. */
const looks: Record<AnyState, [LucideIcon, string]> = {
  works: [CircleCheck, "text-good"],
  ok: [CircleCheck, "text-good"],
  checked: [CircleCheck, "text-good"],
  merged: [CircleCheck, "text-quiet"],
  // The same word means the domain for apps, and a merge for deployments.
  waiting: [Clock, "text-info"],
  checking: [CircleDashed, "text-info"],
  failing: [TriangleAlert, "text-warn"],
  failed: [TriangleAlert, "text-warn"],
  "check-failed": [TriangleAlert, "text-warn"],
  "no-reports": [CircleHelp, "text-warn"],
  unknown: [CircleHelp, "text-warn"],
  down: [CircleX, "text-bad"],
  off: [CircleMinus, "text-quiet"],
};

export function State({ state, children }: { state: AnyState; children: ReactNode }) {
  const [Icon, color] = looks[state];
  return (
    <span className={`flex items-start gap-1.5 text-sm font-medium ${color}`}>
      <Icon aria-hidden className="mt-0.5 size-4 shrink-0" />
      <span className="min-w-0">{children}</span>
    </span>
  );
}

export const WaitingToMerge = () => <GitPullRequest aria-hidden className="size-5 shrink-0 text-info" />;
