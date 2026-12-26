import type { Deployment, Release } from "@csk-ops/shared/overview";
import { apps, environments, isAppId, type AppId, type Environment } from "@csk-ops/shared/targets";
import * as z from "zod";
import { createSource, fetchOk, type Fetch } from "./source";

const owner = "chalmers-choir";
const infra = `${owner}/csk-infra`;

/** The unauthenticated API has a shared rate limit. Pause API calls, not raw Compose reads, until it resets. */
export function createGitHubApi(fetcher: Fetch = fetch, now = Date.now) {
  let blockedUntil = 0;
  return async (path: string) => {
    if (now() < blockedUntil) throw new Error("GitHub API rate limit; waiting to retry");
    const response = await fetcher(`https://api.github.com/repos/${path}`, {
      signal: AbortSignal.timeout(10_000),
      headers: { Accept: "application/vnd.github+json" },
    });
    const remaining = response.headers.get("x-ratelimit-remaining");
    const retry = response.headers.get("retry-after");
    const secondary = response.status === 403 && /rate limit/i.test(await response.text());
    const rateLimited =
      response.status === 429 || remaining === "0" || (response.status === 403 && retry !== null) || secondary;
    if (rateLimited) {
      const reset = Number(response.headers.get("x-ratelimit-reset")) * 1000;
      const retryUntil = retry === null ? 0 : /^\d+$/.test(retry) ? now() + Number(retry) * 1000 : Date.parse(retry);
      blockedUntil = Math.max(blockedUntil, now() + 60_000, reset || 0, retryUntil || 0);
    }
    if (!response.ok) throw new Error(`GitHub API ${path} answered ${response.status}`);
    return response.json();
  };
}

const release = z.object({ tag_name: z.string(), published_at: z.string(), html_url: z.string() });

/** The version a Compose file pins for the app, whose API image has the suffix `-api` when it has several. */
export function pinnedVersion(app: AppId, compose: string) {
  return new RegExp(`image: ghcr\\.io/${owner}/${app}(?:-api)?:([^@\\s]+)`).exec(compose)?.[1];
}

const pins: Record<Environment, string> = {
  production: "main/production",
  staging: "main/staging",
  development: "dev/dev",
};

const pullRequests = z.array(
  z.object({
    html_url: z.string(),
    created_at: z.string(),
    merged_at: z.string().nullable(),
    merge_commit_sha: z.string().nullable(),
    state: z.enum(["open", "closed"]),
    head: z.object({ ref: z.string(), repo: z.object({ full_name: z.string() }).nullable() }),
  }),
);

const runs = z.object({
  workflow_runs: z.array(
    z.object({ head_sha: z.string(), status: z.string().nullable(), conclusion: z.string().nullable() }),
  ),
});

/** The release bot names its branches `deploy/<app>-<version>` and `deploy-staging/<app>-<version>`. */
function parseBranch(ref: string) {
  const match = /^deploy(-staging)?\/(.+?)-(\d+\.\d+\.\d+.*)$/.exec(ref);
  if (!match || !isAppId(match[2]!)) return undefined;
  return { app: match[2], version: match[3]!, environment: match[1] ? ("staging" as const) : ("production" as const) };
}

export function toDeployments(pullRequestsAnswer: unknown, runsAnswer: unknown): Deployment[] {
  const checks = new Map(runs.parse(runsAnswer).workflow_runs.map((run) => [run.head_sha, run]));
  return pullRequests
    .parse(pullRequestsAnswer)
    .flatMap((pull): Deployment[] => {
      // Anyone can open a pull request from a copy of the repository, with any branch name.
      const target = pull.head.repo?.full_name === infra ? parseBranch(pull.head.ref) : undefined;
      if (!target) return [];
      if (pull.state === "open") return [{ ...target, url: pull.html_url, state: "waiting", at: pull.created_at }];
      if (!pull.merged_at) return [];
      return [
        {
          ...target,
          url: pull.html_url,
          state: checkState(checks.get(pull.merge_commit_sha ?? "")),
          at: pull.merged_at,
        },
      ];
    })
    .sort((a, b) => b.at.localeCompare(a.at));
}

function checkState(run: { status: string | null; conclusion: string | null } | undefined): Deployment["state"] {
  if (!run) return "merged";
  if (run.status !== "completed") return "checking";
  if (run.conclusion === "success") return "checked";
  // The check skips what the release bot merges, since the bot checks that itself.
  return run.conclusion === "skipped" || run.conclusion === "cancelled" ? "merged" : "check-failed";
}

/** Each app/environment has its own last-good cache. One unavailable target must not hide the others. */
export function createGitHubSources(fetcher: Fetch = fetch, now = Date.now) {
  const api = createGitHubApi(fetcher, now);
  const releases = apps.map(
    ({ id }) =>
      [
        id,
        createSource<Release>(
          "github",
          20 * 60,
          async () => {
            const { tag_name, published_at, html_url } = release.parse(await api(`${owner}/${id}/releases/latest`));
            return { version: tag_name.replace(/^v/, ""), publishedAt: published_at, url: html_url };
          },
          now,
        ),
      ] as const,
  );
  const pinsReaders = apps.flatMap(({ id }) =>
    environments.map(
      (environment) =>
        [
          `${id}/${environment}`,
          createSource<string>(
            "github",
            60,
            async () => {
              const url = `https://raw.githubusercontent.com/${infra}/${pins[environment]}/${id}/compose.yml`;
              const version = pinnedVersion(id, await (await fetchOk(url, undefined, fetcher)).text());
              if (!version) throw new Error(`No image pin found for ${id}/${environment}`);
              return version;
            },
            now,
          ),
        ] as const,
    ),
  );
  const deployments = createSource<Deployment[]>(
    "github",
    5 * 60,
    async () => {
      const [pulls, checks] = await Promise.all([
        api(`${infra}/pulls?state=all&sort=updated&direction=desc&per_page=50`),
        api(`${infra}/actions/workflows/check-deployment.yml/runs?event=push&per_page=50`),
      ]);
      return toDeployments(pulls, checks);
    },
    now,
  );
  return {
    releases: async () => new Map(await Promise.all(releases.map(async ([id, read]) => [id, await read()] as const))),
    wanted: async () => new Map(await Promise.all(pinsReaders.map(async ([id, read]) => [id, await read()] as const))),
    deployments,
  };
}
