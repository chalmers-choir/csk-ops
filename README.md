# CSK Ops

CSK Ops shows how the CSK apps are doing: whether they work, which version runs in production, staging and dev, and
which releases are on their way or wait for someone. The status dashboard reads only; GitHub operators can explicitly
authorize supported app-owned maintenance commands.

Hub admins and this year's Webmästeriet can sign in to view status. Operators sign in through GitHub, independently of Hub.

## Get started

Install [Bun](https://bun.sh/), then run:

```sh
bun install --frozen-lockfile
bun run dev
```

Open <http://127.0.0.1:5176> and press **Sign in locally**. You see made-up data with one example of every problem.

## Where to go next

| I want to…                             | Read                                                                                             |
| -------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Know where the information comes from  | [Architecture](docs/architecture.md)                                                             |
| Add an app, or something new to show   | [Architecture](docs/architecture.md#adding-to-it)                                                |
| Change and test it on my computer      | [Development](docs/development.md)                                                               |
| Search the logs, or use it without Ops | [Logs in csk-infra](https://github.com/chalmers-choir/csk-infra/blob/main/docs/observability.md) |
| Fix an app that is down                | [Troubleshooting](https://github.com/chalmers-choir/csk-infra/blob/main/docs/troubleshooting.md) |
| Release a version                      | [Releasing](https://github.com/chalmers-choir/.github/blob/main/docs/releasing.md)               |
