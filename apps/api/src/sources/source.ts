import type { SourceName } from "@csk-ops/shared/overview";
import { log } from "../log";

/** The last answer, and whether the latest attempt failed. After a failure `value` is the last good answer, if any. */
export type Answer<T> = { value: T | undefined; failed: boolean };

/**
 * Asks a source only when someone looks, at most once per `seconds`. That keeps us well below GitHub's limit of 60
 * questions an hour without a token.
 */
export function createSource<T>(name: SourceName | "health", seconds: number, load: () => Promise<T>, now = Date.now) {
  let answer: Promise<Answer<T>> | undefined;
  let last: T | undefined;
  let askedAt = 0;

  return (): Promise<Answer<T>> => {
    if (answer && now() - askedAt < seconds * 1000) return answer;
    askedAt = now();
    answer = load().then(
      (value) => {
        last = value;
        return { value, failed: false };
      },
      (error: unknown) => {
        log.warn("source.failed", { source: name, err: error });
        return { value: last, failed: true };
      },
    );
    return answer;
  };
}

/** Fetches and fails on an unsuccessful status or after 10 seconds. */
export type Fetch = (url: string | URL, init?: RequestInit) => Promise<Response>;

export async function fetchOk(url: string | URL, init?: RequestInit, fetcher: Fetch = fetch) {
  const response = await fetcher(url, { signal: AbortSignal.timeout(10_000), ...init });
  if (!response.ok) throw new Error(`${new URL(url).host} answered ${response.status}`);
  return response;
}

/** Enforce the caller's deadline even if an underlying transport fails to settle after abort. */
export function untilAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const aborted = () => reject(signal.reason);
    signal.addEventListener("abort", aborted, { once: true });
    if (signal.aborted) aborted();
    void promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", aborted));
  });
}
