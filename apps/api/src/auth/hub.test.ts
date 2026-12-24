import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHub } from "./hub";

/** A small Hub: it signs real tokens, so that the whole exchange is checked and not only our own code. */
const issuer = "https://hub.example.test/api/auth";
const claim = "https://chalmerssangkor.se/claims/website-roles";
const realFetch = globalThis.fetch;
let nonce = "";
let roles: string[] | undefined = ["admin"];

beforeAll(async () => {
  const keys = await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  );
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

  async function idToken() {
    const now = Math.floor(Date.now() / 1000);
    const content = `${encode({ alg: "RS256", kid: "1" })}.${encode({ iss: issuer, sub: "user-1", aud: "ops", iat: now, exp: now + 60, nonce })}`;
    const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", keys.privateKey, new TextEncoder().encode(content));
    return `${content}.${Buffer.from(signature).toString("base64url")}`;
  }

  const answers: Record<string, () => unknown> = {
    "/api/auth/.well-known/openid-configuration": () => ({
      issuer,
      authorization_endpoint: `${issuer}/oauth2/authorize`,
      token_endpoint: `${issuer}/oauth2/token`,
      userinfo_endpoint: `${issuer}/oauth2/userinfo`,
      jwks_uri: `${issuer}/jwks`,
      id_token_signing_alg_values_supported: ["RS256"],
    }),
    "/api/auth/jwks": async () => ({
      keys: [{ ...(await crypto.subtle.exportKey("jwk", keys.publicKey)), kid: "1", alg: "RS256", use: "sig" }],
    }),
    "/api/auth/oauth2/token": async () => ({ access_token: "token", token_type: "Bearer", id_token: await idToken() }),
    "/api/auth/oauth2/userinfo": () => ({ sub: "user-1", name: "Test Person", ...(roles && { [claim]: roles }) }),
  };
  globalThis.fetch = (async (input: Request | string | URL) => {
    const { pathname } = new URL(input instanceof Request ? input.url : input);
    return answers[pathname] ? Response.json(await answers[pathname]()) : new Response(null, { status: 404 });
  }) as typeof fetch;
});

afterAll(() => {
  globalThis.fetch = realFetch;
});

const hub = createHub({ origin: "https://ops.example.test", issuer, clientId: "ops", clientSecret: "secret" });

test("sign-in goes to Hub with PKCE and returns who signed in", async () => {
  const { url, transaction } = await hub.begin();
  const { searchParams } = new URL(url);
  expect(searchParams.get("redirect_uri")).toBe("https://ops.example.test/api/auth/callback");
  expect(searchParams.get("code_challenge_method")).toBe("S256");
  nonce = transaction.nonce;
  const search = `?code=code&state=${transaction.state}`;
  expect(await hub.finish(search, transaction)).toEqual({ id: "user-1", name: "Test Person", allowed: true });

  roles = undefined;
  expect(await hub.finish(search, transaction)).toMatchObject({ allowed: false });
});

test("an answer for another sign-in is refused", async () => {
  const { transaction } = await hub.begin();
  nonce = transaction.nonce;
  expect(hub.finish("?code=code&state=other", transaction)).rejects.toThrow();
  nonce = "other";
  expect(hub.finish(`?code=code&state=${transaction.state}`, transaction)).rejects.toThrow();
});
