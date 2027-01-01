# Architecture

One server answers the API and serves the web app. It has no database. It collects feature health every five minutes
and Loki retains the results; other sources are read on demand and cached briefly.

## Where the information comes from

| What                                   | Source                                                                                                    | Asked at most every |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------- | ------------------- |
| Public DNS/TLS/HTTP and public version | `/api/health` on its public address                                                                       | 15 seconds          |
| Errors in the last day                 | Loki                                                                                                      | minute              |
| Which features work                    | Ops polls direct app APIs every five minutes; Loki retains these results and legacy checks during rollout | 30 seconds          |
| Which version should run               | The Compose files in csk-infra, on `main` and `dev`                                                       | minute              |
| Deployments                            | The release bot's pull requests in csk-infra, and its deployment check                                    | 5 minutes           |
| Latest releases                        | GitHub Releases                                                                                           | 20 minutes          |

GitHub is read without a token, since everything there is public. It then allows 60 questions an hour from one address,
which is why releases and deployments are asked for so seldom.

When a source doesn't answer, the page labels its last known answer as stale, or says that no answer is available yet.
Release and desired-version reads have separate caches for each app or deployment target, so a failed GitHub request
only affects that target. After GitHub reports an exhausted limit or a secondary rate limit, API requests wait for the
reported reset or Retry-After time (at least one minute); raw Compose file reads remain independent.

Feature reports are grouped by version as well as stack and feature. A fresh authenticated diagnostic round identifies
the app, tier and version that answered it without needing the public endpoint. The separate public health check uses
ordinary DNS and TLS, and validates the health response for the intended environment. Broken public reachability or a
different public version cannot make the overall status green, but does not erase the diagnostic observations.
Legacy reports for other versions are labelled separately; if logs cannot be fetched, feature status is unknown.

**Loki has no password** and holds every app's logs. CSK Ops reaches it on a private network, asks only for
`ops.feature-polled`, `ops.feature-source`, legacy `feature.checked` and the number of errors, and passes on only the known fields of those lines.

## CSK Ops and Grafana

CSK Ops is where you start: is everything fine, what runs, and what can be done about it. Grafana is where you dig when
something looks wrong, with logs, graphs and alerts. Link between them instead of building the same thing twice.

- An environment on an app's page links to its logs and graphs in Grafana.
- An alert links to `/<repository>#<environment>`, such as `/csk-bookie#staging`. Keep those addresses.

The Tools page gives operators links to Grafana and Mailpit. These are independent sign-ins, not Ops API integrations
or live health checks. The server returns the tool list only to a GitHub operator session. Hub viewers keep the ordinary
status overview and existing Grafana deep links.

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

Both providers are independently configurable. At least one is required in a deployment. The status dashboard stays read-only. The separately authorized maintenance page can run bounded app-owned commands. Developer sign-in is a loopback-only sample-data fixture, not a recovery account.

Hub viewer sessions expire absolutely after 12 hours, while GitHub operator sessions expire after four hours, without renewal. There is no database, so team or role removal does not revoke an individual existing session early. Disabling its provider or rotating `COOKIE_SECRET` invalidates the corresponding sessions. Sign-out clears the browser's cookie. After upgrading, existing Hub cookies require a fresh sign-in.

When both providers are unavailable, use the separately documented infrastructure recovery tools, not a fallback password in Ops.

## Adding to it

- **An app** is one line in [`targets.ts`](../shared/targets.ts), the list of monitored apps and environments. Public origins come from [shared runtime](https://github.com/chalmers-choir/csk-shared/tree/main/packages/runtime).
- **A source** is a file in [`sources`](../apps/api/src/sources), wrapped in `createSource` so that it is asked once for
  everyone and may fail without taking the page down.
- **Something about one app in one environment** belongs on the app's page, in the selected environment on that app’s page.
- **An API route** goes after `requireViewer` in [`app.ts`](../apps/api/src/app.ts). Everything there needs a session. The public same-origin
  browser exception reporter is an explicit exception.

A viewer session only permits ordinary status reads. Sensitive technical routes must use `requireOperator` after `requireViewer`. A route that changes something must also freshly verify authorization with GitHub and log the stable actor ID with `log.audit`; the operator role snapshot can be up to four hours old. The app that is changed must check the request too, and not
trust it because it comes from CSK Ops. Writes from other sites are already refused.

## Direct app diagnostics

Ops starts its server-side feature poller immediately, then every five minutes. It runs without a browser and
never overlaps rounds. The overview and each environment card show one feature list for operators and Hub viewers.
Only a complete, fresh authenticated round replaces legacy Loki feature reports. The list preserves original check
times and identifies the version observed internally. The public check is independent: it can fail while the internal
diagnostics work, or show that the public and diagnostic versions disagree.
Storage and inventory diagnostics remain operator-only and are not part of the poller.

GitHub operators can reload feature health for a single configured environment owned by their Ops deployment. A reload
shares an in-flight poll for that target, or reuses its completed collection for 30 seconds; the five-minute schedule
and receiving app observation caches remain unchanged. The same Loki events identify manual or scheduled collection.
The collector makes the completed result available to the overview for up to a minute while Loki catches up, using the
same freshness and version rules. Other target polls and public health checks retain their ordinary cadence.

Ops logs one `ops.feature-source` per target with its collection time, state and verified version when known;
a fresh source includes the number of features. Each `ops.feature-polled` row has the target identity, original
observation time, matching collection time, safe state and optional safe failure reason. Loki accepts completed
rounds only from that environment's responsible Ops stack. These events contain no credentials or response bodies.
Receivers advertise the actual reuse duration of each observation as `reuseMs`. Ops preserves this optional field
in its feature log rows and allows a result to be at most the greater of 11 minutes or its declared reuse duration
plus one five-minute poll interval. Reuse cannot exceed 30 minutes. A complete collection round still expires
after 11 minutes regardless of reuse. During the receiver upgrade only, observations without metadata use the
former 35-minute allowance for Hub and Bookie email; all other legacy observations retain the ordinary limit.

Keep existing Grafana alerts and legacy feature checks until the new alert source and deployment coverage are verified.
The temporary production domain-wait exception requires explicit HTTP 4xx evidence or a matching current-version
legacy report; timeouts remain failures.

Machine diagnostics still use the app's canonical HTTPS origin and ordinary DNS/TLS. There is no alternate route or
DNS override. A broken public domain can therefore prevent both sources from answering, even though their results are
now independent. In particular, the production website may remain unavailable until its domain cutover.

The optional `DIAGNOSTICS_CLIENTS` setting uses one dedicated service client per target environment, not one per app.
Ops derives each issuer and audience from that target's tier using shared runtime, independently of its own sign-in tier.
In each target Hub, grant only the intended scopes `api:<app-repository>.diagnostics.read` for the app's exact public HTTPS
origin. Ops uses the same credential pair for each grant in that environment, but obtains separately scoped tokens by
app and never sends a token to another origin. The website's canonical routes end in `/`; other apps do not. Configure
and rotate these credentials using the [infrastructure guide](https://github.com/chalmers-choir/csk-infra/blob/main/docs/credentials.md#csk-ops-read-diagnostics).
Production Ops targets only production; staging Ops targets staging and DEV. Local sample data never reads live diagnostics. Receiving apps do not keep an
Ops client-ID allowlist; signed issuer, audience, machine identity and scope are their authorization boundary.

Storage appears separately when an app publishes the supported read-only capability descriptors for that environment.
The browser warms the current-version catalog and database counts of configured in-scope environments after operator sign-in, with two background targets at a time and shared query keys. Selected counts continue refreshing while the page is open; the bounded bucket inventory runs only on explicit request,
coalesces concurrent reads, and reuses a completed scan for one minute. Unknown and partial totals never appear as zero.
The listing is not a database integrity check and unmatched objects are not necessarily safe to delete. Retry-deferred
records do not count failed attempts. No raw secrets, object keys, contents or arbitrary remote commands are exposed.

## Navigation

The Applications overview is a matrix of app and environment status, incident warnings and deployment history.
Each environment cell opens the matching app hash; an app name opens the Ops deployment's own tier by default.
The Infrastructure area reports the monitoring sources, not fabricated infrastructure-component checks.
Tools links to independent sign-ins. Maintenance lists only supported commands in the operator's permitted environments.
Viewer sessions never prefetch technical diagnostics or receive the independent tool list.

## Maintenance

Each receiving app publishes explicitly registered, parameterless commands in its authenticated catalog. Ops
renders any validated descriptor and requests exactly `api:<app>.maintenance.<command-id>.run` only for explicit
execution. Adding another parameterless command requires only the receiving app's registration and the matching
Hub scope grant, not an Ops code change. The first actual command is `storage-cleanup`, which uses the existing
bounded managed-file cleanup rather than deleting from the bucket inventory. Catalog reads use diagnostics.read. Production Ops never accesses staging or DEV
commands, and staging Ops never accesses production commands. An older app or missing grant makes the operation
unavailable; no new secret or arbitrary target URL is needed.

Roll out only after the matching receivers publish the storage-cleanup command. In each target-tier Hub, retain
the existing diagnostics.read grants and add exactly `api:<app>.maintenance.storage-cleanup.run` to the existing
Ops service client on the corresponding app API resource. Production requires its production client; staging
and DEV require their separate target-tier clients. The DEV seeded client and its wizard must include the
new grant only after the receiver rollout. Update that seed/wizard separately if required, so a DEV reset
does not silently discard the permission. No additional client or credentials are needed.

Prepare creates a five-minute, one-use in-memory intent bound to the stable GitHub operator identity, exact app,
environment, serving version and command metadata, then takes the operator directly to GitHub. OAuth rechecks active team membership
and the same numeric user ID. No OAuth token is retained and the callback does not execute anything. The operator
must explicitly confirm after authorization; another same-origin write consumes the intent before the dispatch.
Ops rechecks the current serving version and command metadata, and the receiving app checks the exact scope and
expected version. Both sides audit a shared command request ID; the app records the verified service identity and
the asserted operator separately (the GitHub operator is not a delegated Hub user).

Only safe metrics declared by the command are returned. A lost, malformed or timed-out reply is unknown, not a
failed operation: check diagnostics and logs before considering another command. Ops never retries writes
automatically; the app controls concurrent work and replay. Maintenance prefetch reads only its catalog, and the
browser and server diagnostic caches for the exact target are invalidated after a reported or uncertain write, including on-demand inventory. No checks are triggered by invalidation; each uses its normal next read. Local CLI and startup cleanup remain independent; no migration, reset, seed,
or arbitrary URL/shell access is registered in this rollout.

## Browser exception reports

Unexpected browser exceptions, including sign-in failures caused by frontend code, use the shared logging browser helper and
same-origin `POST /api/browser-errors`. The server logs only the bounded error category and optional numeric bundle location as
`browser.error`. The helper sends no cookies; report bodies contain no messages, raw stacks, URLs or user data. Expected API errors
and access refusals are not reported. This diagnostic signal is not trusted as an audit event.
