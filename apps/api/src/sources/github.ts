import type { Deployment, Release } from "@csk-ops/shared/overview";
import { apps, environments, isAppId, type AppId, type Environment } from "@csk-ops/shared/targets";
import * as z from "zod";
import { fetchOk } from "./source";

const owner = "chalmers-choir";
const infra = `${owner}/csk-infra`;

/** Everything read here is public, so CSK Ops needs no access to GitHub. */
const api = async (path: string) =>
  (
    await fetchOk(`https://api.github.com/repos/${path}`, { headers: { Accept: "application/vnd.github+json" } })
  ).json();

const release = z.object({ tag_name: z.string(), published_at: z.string(), html_url: z.string() });

export async function readReleases() {
  const releases = await Promise.all(
    apps.map(async ({ id }): Promise<[AppId, Release]> => {
      const { tag_name, published_at, html_url } = release.parse(await api(`${owner}/${id}/releases/latest`));
      return [id, { version: tag_name.replace(/^v/, ""), publishedAt: published_at, url: html_url }];
    }),
  );
  return new Map(releases);
}

/** The version a Compose file pins for the app, whose API image has the suffix `-api` when it has several. */
export function pinnedVersion(app: AppId, compose: string) {
  return new RegExp(`image: ghcr\\.io/${owner}/${app}(?:-api)?:([^@\\s]+)`).exec(compose)?.[1];
}

const pins: Record<Environment, string> = {
  production: "main/production",
  staging: "main/staging",
  development: "dev/dev",
};

/** What should run where. These files aren't part of GitHub's API and don't count towards its limit. */
export async function readWantedVersions() {
  const versions = await Promise.all(
    apps.flatMap(({ id }) =>
      environments.map(async (environment) => {
        const url = `https://raw.githubusercontent.com/${infra}/${pins[environment]}/${id}/compose.yml`;
        return [`${id}/${environment}`, pinnedVersion(id, await (await fetchOk(url)).text())] as const;
      }),
    ),
  );
  return new Map(versions);
}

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

export async function readDeployments() {
  const [pulls, checks] = await Promise.all([
    api(`${infra}/pulls?state=all&sort=updated&direction=desc&per_page=50`),
    api(`${infra}/actions/workflows/check-deployment.yml/runs?event=push&per_page=50`),
  ]);
  return toDeployments(pulls, checks);
}
