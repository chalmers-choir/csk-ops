import { expect, test } from "bun:test";
import { createGitHubApi, createGitHubSources, pinnedVersion, toDeployments } from "./github";
import { errorCounts, latestReports } from "./logs";
import { createSource } from "./source";

const line = (fields: object) =>
  JSON.stringify({ msg: "feature.checked", version: "1.0.0", feature: "email", state: "ok", ...fields });

test("only the latest result of each feature counts, and other lines are ignored", () => {
  const answer = {
    data: {
      result: [
        {
          stream: { stack: "csk-hub" },
          values: [
            ["2", line({ time: "2026-12-24T07:05:00Z", state: "failed", reason: "timeout", secret: "no" })],
            ["1", line({ time: "2026-12-24T07:00:00Z" })],
            ["3", "feature.checked but not JSON"],
            ["4", JSON.stringify({ msg: "request.completed", note: "feature.checked" })],
          ],
        },
      ],
    },
  };
  expect([...latestReports(answer).get("csk-hub")!.values()]).toEqual([
    { feature: "email", state: "failed", reason: "timeout", version: "1.0.0", checkedAt: "2026-12-24T07:05:00Z" },
  ]);
});

test("errors are counted for each stack", () => {
  const result = [{ metric: { stack: "csk-hub-dev" }, value: [1798099476.031, "12"] }];
  expect(errorCounts({ data: { result } })).toEqual(new Map([["csk-hub-dev", 12]]));
});

test("the version comes from the API image, or the only image", () => {
  const compose = `
    image: ghcr.io/chalmers-choir/csk-hub-web:0.7.0@sha256:1
    image: ghcr.io/chalmers-choir/csk-hub-api:0.8.0@sha256:2`;
  expect(pinnedVersion("csk-hub", compose)).toBe("0.8.0");
  expect(pinnedVersion("utantill", "image: ghcr.io/chalmers-choir/utantill:0.0.12@sha256:1")).toBe("0.0.12");
  expect(pinnedVersion("klokkylen", compose)).toBeUndefined();
});

test("deployments are the release bot's pull requests, with what the check said", () => {
  const pull = (ref: string, sha: string, change: object = {}) => ({
    html_url: `https://example.test/${sha}`,
    created_at: "2026-12-24T06:00:00Z",
    merged_at: "2026-12-24T07:00:00Z",
    merge_commit_sha: sha,
    state: "closed",
    head: { ref, repo: { full_name: "chalmers-choir/csk-infra" } },
    ...change,
  });
  const run = (head_sha: string, conclusion: string | null) => ({
    head_sha,
    conclusion,
    status: conclusion ? "completed" : "in_progress",
  });
  const deployments = toDeployments(
    [
      pull("deploy/chalmers-sangkor-0.4.0", "a", {
        state: "open",
        merged_at: null,
        created_at: "2026-12-24T08:00:00Z",
      }),
      pull("deploy-staging/csk-hub-1.0.0-beta.2", "b"),
      pull("deploy/csk-hub-0.9.0", "c"),
      pull("deploy/klokkylen-0.3.3", "d"),
      pull("deploy/utantill-0.0.12", "e"),
      pull("deploy/csk-bookie-0.1.0", "f", { merged_at: null }),
      pull("deploy/csk-bookie-0.4.0", "g", { head: { ref: "deploy/csk-bookie-0.4.0", repo: { full_name: "evil/x" } } }),
      pull("claude/deploy-something-1.0.0", "h"),
    ],
    { workflow_runs: [run("b", "success"), run("c", "failure"), run("d", "skipped"), run("e", null)] },
  );
  expect(
    deployments.map(({ app, version, environment, state }) => [app, version, environment, state].join(" ")),
  ).toEqual([
    "chalmers-sangkor 0.4.0 production waiting",
    "csk-hub 1.0.0-beta.2 staging checked",
    "csk-hub 0.9.0 production check-failed",
    "klokkylen 0.3.3 production merged",
    "utantill 0.0.12 production checking",
  ]);
});

test("a source is asked once for everyone, and keeps its last answer when it fails", async () => {
  let asked = 0;
  const read = createSource("github", 0.05, async () => {
    if (++asked > 1) throw new Error("no answer");
    return "answer";
  });
  const good = { value: "answer", failed: false };
  expect(await Promise.all([read(), read()])).toEqual([good, good]);
  expect(asked).toBe(1);
  await Bun.sleep(60);
  expect(await read()).toEqual({ value: "answer", failed: true });
});

test("feature reports retain separate versions even when an older version reports later", () => {
  const result = latestReports({
    data: {
      result: [
        {
          stream: { stack: "csk-hub" },
          values: [
            ["1", line({ time: "2026-12-24T07:00:00Z", version: "2.0.0" })],
            ["2", line({ time: "2026-12-24T07:05:00Z", version: "1.0.0", state: "failed" })],
          ],
        },
      ],
    },
  });
  expect([...result.get("csk-hub")!.values()].map(({ version, state }) => [version, state])).toEqual([
    ["2.0.0", "ok"],
    ["1.0.0", "failed"],
  ]);
});

test("GitHub failures retain only the last good answer of the affected app or environment", async () => {
  let now = 100_000;
  let version = "1.0.0";
  const fake = async (input: string | URL) => {
    const url = new URL(input);
    const isHub = url.pathname.includes("/csk-hub/");
    const isBookie = url.pathname.includes("/csk-bookie/");
    const isHubStaging = isHub && url.pathname.includes("/staging/");
    if (url.host === "raw.githubusercontent.com") {
      if (isHubStaging && version === "2.0.0") return new Response(null, { status: 500 });
      const app = url.pathname.split("/").at(-2);
      return new Response(`image: ghcr.io/chalmers-choir/${app}:${version}`);
    }
    if (isBookie || (isHub && version === "2.0.0")) return new Response(null, { status: 404 });
    return Response.json({ tag_name: `v${version}`, published_at: "2026-01-01", html_url: "https://example.test" });
  };
  const sources = createGitHubSources(fake, () => now);
  const first = await sources.releases();
  expect(first.get("csk-hub")).toMatchObject({ failed: false, value: { version: "1.0.0" } });
  expect(first.get("csk-bookie")).toEqual({ failed: true, value: undefined });
  expect((await sources.wanted()).get("csk-hub/staging")).toEqual({ failed: false, value: "1.0.0" });
  version = "2.0.0";
  now += 20 * 60_000 + 1;
  const [releases, wanted] = await Promise.all([sources.releases(), sources.wanted()]);
  expect(releases.get("csk-hub")).toMatchObject({ failed: true, value: { version: "1.0.0" } });
  expect(releases.get("utantill")).toMatchObject({ failed: false, value: { version: "2.0.0" } });
  expect(wanted.get("csk-hub/staging")).toEqual({ failed: true, value: "1.0.0" });
  expect(wanted.get("csk-hub/production")).toEqual({ failed: false, value: "2.0.0" });
});

test("GitHub API waits for rate reset and Retry-After, independently of raw file reads", async () => {
  let now = 100_000;
  let called = 0;
  const fake = async () => {
    called++;
    if (called === 1)
      return new Response(null, { status: 403, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "300" } });
    if (called === 2) return new Response(null, { status: 429, headers: { "retry-after": "400" } });
    return Response.json({ ok: true });
  };
  const api = createGitHubApi(fake, () => now);
  await expect(api("first")).rejects.toThrow();
  now = 299_999;
  await expect(api("blocked")).rejects.toThrow("rate limit");
  expect(called).toBe(1);
  now = 300_000;
  await expect(api("second")).rejects.toThrow();
  now = 699_999;
  await expect(api("blocked")).rejects.toThrow("rate limit");
  expect(called).toBe(2);
  now = 700_000;
  expect(await api("third")).toEqual({ ok: true });
  expect(called).toBe(3);
});

test("raw pins keep refreshing during an API rate limit and recover independently", async () => {
  let now = 100_000;
  let calls = 0;
  const fake = async (input: string | URL) => {
    const url = new URL(input);
    if (url.host === "raw.githubusercontent.com") {
      const app = url.pathname.split("/").at(-2);
      return new Response(`image: ghcr.io/chalmers-choir/${app}:${now}`);
    }
    calls++;
    return new Response("secondary rate limit", { status: 403, headers: { "retry-after": "600" } });
  };
  const sources = createGitHubSources(fake, () => now);
  const first = await sources.releases();
  expect(first.get("csk-hub")).toEqual({ failed: true, value: undefined });
  const before = calls;
  now += 5 * 60_000;
  expect(await sources.deployments()).toEqual({ failed: true, value: undefined });
  expect(calls).toBe(before);
  expect((await sources.wanted()).get("csk-hub/production")).toEqual({ failed: false, value: "400000" });
  now += 60_001;
  expect((await sources.wanted()).get("csk-hub/production")).toEqual({ failed: false, value: "460001" });
  expect(calls).toBe(before);
});
