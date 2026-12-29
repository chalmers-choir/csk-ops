# Development

[Get started](../README.md#get-started) first. The API is in `apps/api`, the web app in `apps/web`, and the list of apps
and the types they share in `shared`.

## Data

The server validates common runtime settings through `@chalmers-choir/runtime` before serving traffic.
The development launcher uses loopback and the release image reports its baked version. No preview tier is supported.

Without settings you see sample data, from [`sample.ts`](../apps/api/src/sample.ts). It should have an example of every
state, so add one when you add a state.

To see live data, configure a real sign-in provider and the address of Loki in `.env`. Loki can't be reached from the internet, so this only works where something gives you access to it.

## Checks

| Command             | Checks                                                                                                    |
| ------------------- | --------------------------------------------------------------------------------------------------------- |
| `bun run format`    | Formats the files                                                                                         |
| `bun run lint`      | Lint errors                                                                                               |
| `bun run typecheck` | Types                                                                                                     |
| `bun run test:unit` | The API, sign-in and the wording                                                                          |
| `bun run test:e2e`  | The built page in a browser, on a computer and a phone. Run `bunx playwright install chromium` once first |

The [application contract](https://github.com/chalmers-choir/.github/blob/main/docs/application-contract.md) says what the
app must do to be deployed. Settings are described in [`.env.example`](../.env.example).
