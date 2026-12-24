import { fetchWithRequestId } from "@chalmers-choir/logging";
import * as oidc from "openid-client";
import type { HubConfig } from "../config";

export const callbackPath = "/api/auth/callback";

const rolesClaim = "https://chalmerssangkor.se/claims/website-roles";

export type Transaction = { verifier: string; state: string; nonce: string };

export type HubUser = { id: string; name: string | null; allowed: boolean };

/** Hub's website access: Hub admins and this year's Webmästeriet, the same people as in Grafana. */
export function hasAccess(profile: Record<string, unknown>) {
  const roles = profile[rolesClaim];
  return Array.isArray(roles) && roles.includes("admin");
}

export function createHub({ origin, issuer, clientId, clientSecret }: HubConfig) {
  const redirectUri = origin + callbackPath;
  let discovery: Promise<oidc.Configuration> | undefined;

  function discover() {
    discovery ??= oidc
      .discovery(
        new URL(issuer),
        clientId,
        { token_endpoint_auth_method: "client_secret_basic" },
        oidc.ClientSecretBasic(clientSecret),
        {
          timeout: 10,
          execute: [oidc.enableNonRepudiationChecks],
          [oidc.customFetch]: fetchWithRequestId as oidc.CustomFetch,
        },
      )
      .then((config) => {
        if (config.serverMetadata().issuer !== issuer) throw new Error("Hub's issuer doesn't match OIDC_ISSUER");
        return config;
      })
      .catch((error: unknown) => {
        // Hub may have been down. Try again at the next sign-in.
        discovery = undefined;
        throw error;
      });
    return discovery;
  }

  return {
    async begin() {
      const config = await discover();
      const transaction: Transaction = {
        verifier: oidc.randomPKCECodeVerifier(),
        state: oidc.randomState(),
        nonce: oidc.randomNonce(),
      };
      const url = oidc.buildAuthorizationUrl(config, {
        redirect_uri: redirectUri,
        scope: "openid profile",
        code_challenge: await oidc.calculatePKCECodeChallenge(transaction.verifier),
        code_challenge_method: "S256",
        state: transaction.state,
        nonce: transaction.nonce,
      });
      return { url: url.href, transaction };
    },

    async finish(search: string, { verifier, state, nonce }: Transaction): Promise<HubUser> {
      const config = await discover();
      const callback = new URL(redirectUri);
      callback.search = search;
      const tokens = await oidc.authorizationCodeGrant(config, callback, {
        pkceCodeVerifier: verifier,
        expectedState: state,
        expectedNonce: nonce,
        idTokenExpected: true,
      });
      const { sub } = tokens.claims()!;
      const profile = await oidc.fetchUserInfo(config, tokens.access_token, sub);
      return { id: sub, name: profile.name?.trim() || null, allowed: hasAccess(profile) };
    },
  };
}

export type Hub = Pick<ReturnType<typeof createHub>, "begin" | "finish">;
