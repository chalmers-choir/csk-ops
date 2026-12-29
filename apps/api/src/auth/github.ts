import { createHash, randomBytes } from "node:crypto";
import * as z from "zod";

export const githubCallbackPath = "/api/auth/github/callback";
const githubOrganization = "chalmers-choir";
const operatorTeam = "webmasters-active";
export const operatorSessionLifetimeMs = 4 * 60 * 60 * 1000;

export type GitHubConfig = { clientId: string; clientSecret: string; origin: URL };

const random = () => randomBytes(32).toString("base64url");
const randomValue = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const transactionSchema = z.object({ state: randomValue, verifier: randomValue, startedAt: z.number().int() });
export type GitHubTransaction = z.infer<typeof transactionSchema>;
export const isGitHubTransaction = (value: unknown): value is GitHubTransaction =>
  transactionSchema.safeParse(value).success;

const tokenSchema = z.object({ access_token: z.string().min(1), token_type: z.string().regex(/^bearer$/i) });
const profileSchema = z.object({
  id: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  login: z.string().min(1),
});
const membershipSchema = z.object({ state: z.enum(["active", "pending"]) });

/** The OAuth token is used only for identity and team membership, never stored or sent to the browser. */
export function createGitHub(config: GitHubConfig, fetcher: typeof fetch = fetch, now = Date.now) {
  const redirectUri = new URL(githubCallbackPath, config.origin).href;
  const request = (url: string, init: RequestInit) =>
    fetcher(url, { ...init, redirect: "error", signal: AbortSignal.timeout(10_000) });

  function begin() {
    const transaction = { state: random(), verifier: random(), startedAt: now() };
    const url = new URL("https://github.com/login/oauth/authorize");
    url.search = new URLSearchParams({
      client_id: config.clientId,
      redirect_uri: redirectUri,
      scope: "read:org",
      state: transaction.state,
      code_challenge: createHash("sha256").update(transaction.verifier).digest("base64url"),
      code_challenge_method: "S256",
      allow_signup: "false",
    }).toString();
    return { url: url.href, transaction };
  }

  async function finish(search: string, transaction: GitHubTransaction) {
    const params = new URLSearchParams(search);
    const code = params.get("code");
    if (
      params.has("error") ||
      !code ||
      params.getAll("code").length !== 1 ||
      params.getAll("state").length !== 1 ||
      params.get("state") !== transaction.state
    ) {
      throw new Error("Invalid GitHub callback");
    }
    const tokenResponse = await request("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: config.clientId,
        client_secret: config.clientSecret,
        redirect_uri: redirectUri,
        code,
        code_verifier: transaction.verifier,
      }),
    });
    if (!tokenResponse.ok) throw new Error("GitHub token exchange failed");
    const token = tokenSchema.parse(await tokenResponse.json());
    const headers = {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token.access_token}`,
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "CSK-Ops",
    };
    const profileResponse = await request("https://api.github.com/user", { headers });
    if (!profileResponse.ok) throw new Error("GitHub identity unavailable");
    const profile = profileSchema.parse(await profileResponse.json());
    const path = `/orgs/${githubOrganization}/teams/${operatorTeam}/memberships/${encodeURIComponent(profile.login)}`;
    const membershipResponse = await request(`https://api.github.com${path}`, { headers });
    const user = {
      id: `github:${profile.id}`,
      name: profile.login,
      provider: "github" as const,
      role: "operator" as const,
      team: operatorTeam,
    };
    if (membershipResponse.status === 404) return { ...user, allowed: false };
    if (!membershipResponse.ok) throw new Error("GitHub membership unavailable");
    const { state } = membershipSchema.parse(await membershipResponse.json());
    return { ...user, allowed: state === "active" };
  }

  return { begin, finish, team: operatorTeam };
}

export type GitHub = ReturnType<typeof createGitHub>;
