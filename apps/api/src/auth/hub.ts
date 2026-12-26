import { createHubSignIn, type HubConfig, type HubIdentity, type LoginTransaction } from "@chalmers-choir/auth";
import { fetchWithRequestId } from "@chalmers-choir/logging";

export const callbackPath = "/api/auth/callback";

const rolesClaim = "https://chalmerssangkor.se/claims/website-roles";

export type HubUser = { id: string; name: string | null; identity: HubIdentity; allowed: boolean };

/** Hub's website access: Hub admins and this year's Webmästeriet, the same people as in Grafana. */
export function hasAccess(profile: Record<string, unknown>) {
  const roles = profile[rolesClaim];
  return Array.isArray(roles) && roles.includes("admin");
}

export function createHub(config: HubConfig) {
  const signIn = createHubSignIn(config, {
    callbackPath,
    fetchHub: fetchWithRequestId as NonNullable<Parameters<typeof createHubSignIn>[1]["fetchHub"]>,
  });

  return {
    issuer: config.expectedIssuer,
    async begin() {
      const { authorization, transaction } = await signIn.begin();
      return { url: authorization.href, transaction };
    },
    async finish(search: string, transaction: LoginTransaction): Promise<HubUser> {
      const { identity, profile } = await signIn.finish(search, transaction);
      if (!profile) throw new Error("Missing Hub profile");
      const name = typeof profile.name === "string" ? profile.name.trim() || null : null;
      return { id: identity.subject, identity, name, allowed: hasAccess(profile) };
    },
  };
}

export type Hub = ReturnType<typeof createHub>;
