# Development

[Get started](../README.md#get-started) first. The API is in `apps/api`, the web app in `apps/web`, and the list of apps
and the types they share in `shared`.

## Data

The server validates common runtime settings through `@chalmers-choir/runtime` before serving traffic.
The development launcher uses loopback and the release image reports its baked version. No preview tier is supported.

Without settings you see sample data, from [`sample.ts`](../apps/api/src/sample.ts). It should have an example of every
state, so add one when you add a state.

To see live data, configure a real sign-in provider and the address of Loki in `.env`. Loki can't be reached from the internet, so this only works where something gives you access to it.

## Browser API

The Hono route definitions describe the OpenAPI contract; shared Zod schemas define the browser-facing data and
TypeScript types. Run `bun run generate:api` after changing a route or schema and commit the checked-in contract and
Hey API SDK. The generator has its own pinned toolchain, independent of application TypeScript.
React Query continues to own query keys, caching and retries. Sign-in redirects remain browser navigations. Existing
authorization, origin checks and manual maintenance input validation are not replaced by generated code. Ops-to-app
service requests are a separate contract and continue to use shared API.

## Checks

| Command                   | Checks                                                                                                    |
| ------------------------- | --------------------------------------------------------------------------------------------------------- |
| `bun run format`          | Formats the files                                                                                         |
| `bun run lint`            | Lint errors                                                                                               |
| `bun run check:generated` | Regenerate the OpenAPI contract and browser SDK, then check for changes                                   |
| `bun run typecheck`       | Types                                                                                                     |
| `bun run test:unit`       | The API, sign-in and the wording                                                                          |
| `bun run test:e2e`        | The built page in a browser, on a computer and a phone. Run `bunx playwright install chromium` once first |

The [application contract](https://github.com/chalmers-choir/.github/blob/main/docs/application-contract.md) says what the
app must do to be deployed. Settings are described in [`.env.example`](../.env.example).
