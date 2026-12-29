# Architecture

One server answers the API and serves the web app. It has no database and stores nothing: it asks its sources when
someone has the page open, and remembers each answer for a short while.

## Where the information comes from

| What                                    | Source                                                                                                                           | Asked at most every |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ------------------- |
| Whether an app answers, and its version | `/api/health` on its public address                                                                                              | 15 seconds          |
| Errors in the last day                  | Loki                                                                                                                             | minute              |
| Which features work (overview, viewer)  | The apps' [own checks](https://github.com/chalmers-choir/.github/blob/main/docs/application-contract.md#feature-checks), in Loki | 30 seconds          |
| Which features work (operator app card) | Direct app API when configured and current, otherwise Loki                                                                       | 30 seconds          |
| Which version should run                | The Compose files in csk-infra, on `main` and `dev`                                                                              | minute              |
| Deployments                             | The release bot's pull requests in csk-infra, and its deployment check                                                           | 5 minutes           |
| Latest releases                         | GitHub Releases                                                                                                                  | 20 minutes          |

GitHub is read without a token, since everything there is public. It then allows 60 questions an hour from one address,
which is why releases and deployments are asked for so seldom.

When a source doesn't answer, the page labels its last known answer as stale, or says that no answer is available yet.
Release and desired-version reads have separate caches for each app or deployment target, so a failed GitHub request
only affects that target. After GitHub reports an exhausted limit or a secondary rate limit, API requests wait for the
reported reset or Retry-After time (at least one minute); raw Compose file reads remain independent.

Feature reports are grouped by version as well as stack and feature. Checks for a different version never establish the
current version's health. Previous-version results are labelled separately, and until new results arrive the app has
no reports. If logs cannot be fetched, current feature status is unknown, not a success or a failure. Health itself
still comes from the public endpoint.

**Loki has no password** and holds every app's logs. CSK Ops reaches it on a private network, asks only for
`feature.checked` and the number of errors, and passes on only the known fields of those lines.

## CSK Ops and Grafana

CSK Ops is where you start: is everything fine, what runs, and what can be done about it. Grafana is where you dig when
something looks wrong, with logs, graphs and alerts. Link between them instead of building the same thing twice.

- An environment on an app's page links to its logs and graphs in Grafana.
- An alert links to `/<repository>#<environment>`, such as `/csk-bookie#staging`. Keep those addresses.

The home page also gives operators links to Grafana, Mailpit and the on-demand staging and DEV Drizzle Gateway page.
These are independent sign-ins, not Ops API integrations or live health checks. Gateway may be stopped or not configured;
follow the [database page guide](https://github.com/chalmers-choir/csk-infra/blob/main/docs/database-browser.md) to
start and stop it independently. The server returns the tool list only to a GitHub operator session. Hub viewers
keep the ordinary status overview and existing Grafana deep links.

Only the rule for what counts as failing is in both, because the alerts must work when CSK Ops is down. Change it in both:
[`overview.ts`](../apps/api/src/overview.ts) here, and
[the alerts](https://github.com/chalmers-choir/csk-infra/blob/main/docs/observability.md) in csk-infra.

## What the states mean

| State                  | Meaning                                                                                    |
| ---------------------- | ------------------------------------------------------------------------------------------ |
| Down                   | `/api/health` doesn't answer, or says that the app can't use its database                  |
| Something fails        | The app answers, but one of its checks failed                                              |
| No reports             | The running version has no reports yet, or some previous features have not reported for it |
| Feature status unknown | The app answers but the feature logs are unavailable                                       |
| Waits for the domain   | Can't work until `chalmerssangkor.se` points to the new website                            |
| Works                  | None of the above; only current-version checks count                                       |

The exception for the domain is in [`overview.ts`](../apps/api/src/overview.ts), and also in the alerts in Grafana.
Remove both when the domain has moved.

A deployment is **Merged** when nothing has checked it separately. That is normal when the release bot merges, because it
checks the deployment itself.

## Access

There are two levels of access:

- **Read-only:** Hub's website access (Hub admins and this year's Webmästeriet) is checked on sign-in through `@chalmers-choir/auth`.
- **Operator:** GitHub OAuth uses the `read:org` scope to check active membership of `chalmers-choir/webmasters-active`. It does not depend on Hub. The signed session retains the GitHub numeric user ID for audit and the account login for display, but never the OAuth token. GitHub does not grant application access to other organization members or owners automatically.

Both providers are independently configurable. At least one is required in a deployment. The existing status dashboard remains read-only; no maintenance actions are implemented here. Developer sign-in is a loopback-only sample-data fixture, not a recovery account.

Hub viewer sessions expire absolutely after 12 hours, while GitHub operator sessions expire after four hours, without renewal. There is no database, so team or role removal does not revoke an individual existing session early. Disabling its provider or rotating `COOKIE_SECRET` invalidates the corresponding sessions. Sign-out clears the browser's cookie. After upgrading, existing Hub cookies require a fresh sign-in.

When both providers are unavailable, use the separately documented infrastructure recovery tools, not a fallback password in Ops.

## Adding to it

- **An app** is one line in [`targets.ts`](../shared/targets.ts), the only list of apps and environments.
- **A source** is a file in [`sources`](../apps/api/src/sources), wrapped in `createSource` so that it is asked once for
  everyone and may fail without taking the page down.
- **Something about one app in one environment** belongs on the app's page, in that environment's card.
- **An API route** goes after `requireViewer` in [`app.ts`](../apps/api/src/app.ts). Everything there needs a session.

A viewer session only permits ordinary status reads. Sensitive technical routes must use `requireOperator` after `requireViewer`. A route that changes something must also freshly verify authorization with GitHub and log the stable actor ID with `log.audit`; the operator role snapshot can be up to four hours old. The app that is changed must check the request too, and not
trust it because it comes from CSK Ops. Writes from other sites are already refused.

## Direct app diagnostics

On each app's environment card, GitHub operators see one feature list. Ops prefers a fresh direct result matching the
version from public health, with its fetch and original check times. If direct data is unavailable, stale or not current,
it labels the problem and falls back to the existing Loki evidence. The overview and Hub viewer cards still use the
ordinary Loki status. The existing domain-wait exceptions remain tied to matching current-version log evidence; a
generic timeout does not establish a domain wait. Keep the Grafana alerts and periodic feature logs while these sources
coexist.

The optional `DIAGNOSTICS_CLIENTS` setting uses one dedicated service client per target environment, not one per app.
In each target Hub, grant only the intended scopes `api:<app-repository>.diagnostics.read` for the app's exact public HTTPS
origin. Ops uses the same credential pair for each grant in that environment, but obtains separately scoped tokens by
app and never sends a token to another origin. The website's canonical routes end in `/`; other apps do not. Configure
and rotate these credentials using the [infrastructure guide](https://github.com/chalmers-choir/csk-infra/blob/main/docs/credentials.md#csk-ops-read-diagnostics).
Only production Ops can target production. Local sample data never reads live diagnostics. Receiving apps do not keep an
Ops client-ID allowlist; signed issuer, audience, machine identity and scope are their authorization boundary.

Storage appears separately when an app publishes the supported read-only capability descriptors for that environment.
Database counts are fetched while the operator's page is open; the bounded bucket inventory runs only on explicit request,
coalesces concurrent reads, and reuses a completed scan for one minute. Unknown and partial totals never appear as zero.
The listing is not a database integrity check and unmatched objects are not necessarily safe to delete. Retry-deferred
records do not count failed attempts. No raw secrets, object keys, contents or arbitrary remote commands are exposed.
