import { expect, test } from "bun:test";
import { pinnedVersion, toDeployments } from "./github";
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
