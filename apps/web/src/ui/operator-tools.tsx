import { useQuery } from "@tanstack/react-query";
import { ArrowUpRight } from "lucide-react";
import { sessionQuery } from "../api";

/** Direct links, deliberately independent of the overview and its sources. */
export function OperatorTools() {
  const { data: session } = useQuery(sessionQuery);
  if (session?.role !== "operator" || !session.tools?.length) return null;

  return (
    <section aria-labelledby="operator-tools-heading">
      <h2 id="operator-tools-heading" className="mb-1 text-lg font-semibold">
        Operator tools
      </h2>
      <p className="mb-3 text-sm text-quiet">
        Each tool requires its own GitHub sign-in. These are links, not live health checks.
      </p>
      <ul className="card divide-y">
        {session.tools.map((tool) => (
          <li key={tool.url}>
            <a href={tool.url} className="flex min-h-14 items-center gap-3 px-4 py-3">
              <span className="min-w-0 flex-1">
                <span className="font-medium">{tool.name}</span>
                {tool.onDemand && <span className="ml-2 text-xs text-quiet">On demand</span>}
                <span className="block text-sm text-quiet">{tool.description}</span>
              </span>
              <ArrowUpRight aria-hidden className="size-4 shrink-0 text-quiet" />
            </a>
          </li>
        ))}
      </ul>
      <p className="mt-2 text-sm text-quiet">
        Gateway may be stopped or not configured. Start and stop it separately; see the{" "}
        <a href="https://github.com/chalmers-choir/csk-infra/blob/main/docs/database-browser.md" className="text-link">
          database page guide
        </a>
        .
      </p>
    </section>
  );
}
