import { ago } from "../words";

export function Time({ at }: { at: string }) {
  return (
    <time dateTime={at} title={new Date(at).toLocaleString("sv-SE")} className="whitespace-nowrap">
      {ago(at)}
    </time>
  );
}
