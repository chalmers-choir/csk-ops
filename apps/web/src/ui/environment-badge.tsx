import { useQuery } from "@tanstack/react-query";
import { runtimeQuery } from "../api";

const looks = {
  staging: { text: "STG", name: "Staging", className: "bg-[#fee685] text-[#461901]" },
  development: { text: "DEV", name: "Development", className: "bg-[#bedbff] text-[#162456]" },
  local: { text: "LOCAL", name: "Local", className: "bg-[#d4d4d4] text-[#171717]" },
};

/** Says that this is not production. Looks the same in every CSK app. */
export function EnvironmentBadge() {
  const { data } = useQuery(runtimeQuery);
  const environment = import.meta.env.DEV ? "local" : data?.environment;
  if (environment !== "staging" && environment !== "development" && environment !== "local") return null;
  const { text, name, className } = looks[environment];
  return (
    <span
      role="img"
      aria-label={name}
      title={name}
      className={`inline-flex h-5 items-center rounded-full px-2 text-xs font-semibold ${className}`}
    >
      {text}
    </span>
  );
}
