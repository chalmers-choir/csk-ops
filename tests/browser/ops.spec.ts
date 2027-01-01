import { expect, test } from "@playwright/test";
import { operatorTools } from "../../apps/api/src/operator-tools";
import { sampleOverview } from "../../apps/api/src/sample";

test("sign in, see how everything is doing, and open an app", async ({ page }) => {
  const problems: string[] = [];
  page.on("console", (message) => {
    // The browser reports the 401 before signing in as an error.
    if (message.type() === "error" && !message.text().includes("401")) problems.push(message.text());
  });

  await page.goto("/");
  await page.getByRole("link", { name: "Sign in locally" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Bookie has a problem in production");
  await expect(page.getByRole("heading", { name: "Operator tools" })).toHaveCount(0);
  await expect(page.getByRole("img", { name: "Staging" })).toBeVisible();
  await expect(page.getByRole("link", { name: /Hub 1.5.0 to production/ })).toBeVisible();

  await page.getByRole("link", { name: "Bookie Production: Something fails" }).click();
  await expect(page.getByText("ETIMEDOUT")).toBeVisible();
  await expect(
    page.locator("#production").getByText("Grafana logs and graphs require infrastructure sign-in."),
  ).toBeVisible();
  await expect(page.locator("#production").getByRole("link", { name: "Logs" })).toHaveAccessibleDescription(
    "Grafana logs and graphs require infrastructure sign-in.",
  );
  const wide = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  expect(wide).toBe(false);

  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("link", { name: "Sign in locally" })).toBeVisible();
  expect(problems).toEqual([]);
});

test("a link to an environment survives signing in", async ({ page }) => {
  await page.goto("/csk-bookie#development");
  await page.getByRole("link", { name: "Sign in locally" }).click();
  await expect(page).toHaveURL("/csk-bookie#development");
  await expect(page.locator("#development")).toBeVisible();
  await expect(page.locator("#production")).toHaveCount(0);

  const logs = await page.locator("#development").getByRole("link", { name: "Logs" }).getAttribute("href");
  expect(new URL(logs!).searchParams.get("panes")).toContain('{stack=\\"csk-bookie-dev\\"}');
  await page
    .getByRole("navigation", { name: "Environment", exact: true })
    .getByRole("link", { name: /Production/ })
    .click();
  await expect(page).toHaveURL("/csk-bookie#production");
  await expect(page.locator("#production").getByRole("link", { name: "14" })).toBeVisible();
  await expect(page.locator("#development")).toHaveCount(0);
  await page.goBack();
  await expect(page.locator("#development")).toBeVisible();
});

test("someone without access is told why", async ({ page }) => {
  await page.goto("/?sign-in=refused");
  await expect(page.getByRole("alert")).toContainText("doesn't have access");
});

test("the page stays clear of the status bar and home indicator on an iPhone", async ({ page }) => {
  const insets = { top: 59, bottom: 34 };
  const devtools = await page.context().newCDPSession(page);
  await devtools.send("Emulation.setSafeAreaInsetsOverride", { insets });
  await page.goto("/");

  // Chromium applies the insets either way, but iOS reports 0 without this.
  await expect(page.locator('meta[name="viewport"]')).toHaveAttribute("content", /viewport-fit=cover/);
  await page.getByRole("link", { name: "Sign in locally" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  const signOut = await page.getByRole("button", { name: "Sign out" }).boundingBox();
  expect(signOut!.y).toBeGreaterThanOrEqual(insets.top);
});

test("the app can be installed on a Home Screen", async ({ page, request }) => {
  await page.goto("/");
  const manifest = await page.locator('link[rel="manifest"]').getAttribute("href");
  const { icons } = await (await request.get(manifest!)).json();
  const phoneIcon = await page.locator('link[rel="apple-touch-icon"]').getAttribute("href");

  // An address without a file answers with the page itself, so check that each one is a picture.
  for (const address of [phoneIcon!, ...icons.map((icon: { src: string }) => icon.src)])
    expect((await request.get(address)).headers()["content-type"]).toBe("image/png");
});

test("older feature reports and stale or unavailable GitHub and logs are labelled", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("link", { name: "Sign in locally" }).click();
  await page.getByRole("link", { name: "Utantill Dev: No reports" }).click();
  const development = page.locator("#development");
  await expect(
    development.getByText("No reports for the running version yet; older results are not current."),
  ).toBeVisible();
  await expect(development.getByText("Previous versions (not current)")).toBeVisible();
  await page.getByRole("link", { name: "All apps" }).click();
  await page.getByRole("link", { name: "Klokkylen Dev: Feature status unknown" }).click();
  await expect(page.getByText("Last known release")).toBeVisible();
  await expect(development.getByText("Feature status unknown")).toBeVisible();
  await expect(development.getByText("Feature reports unavailable; any results shown are last known.")).toBeVisible();
  await expect(development.getByText("Last known target:", { exact: false })).toBeVisible();
  await expect(development.getByText("Error count unavailable.")).toBeVisible();
});

test("deployed sign-in offers separate operator and read-only choices, with no local bypass", async ({ page }) => {
  await page.route("**/api/auth/providers", (route) =>
    route.fulfill({ json: { hub: true, github: true, local: false } }),
  );
  await page.goto("/csk-bookie#staging");
  await expect(page.getByRole("link", { name: "Sign in with GitHub (operator)" })).toHaveAttribute(
    "href",
    "/api/auth/github/sign-in?returnTo=%2Fcsk-bookie%23staging",
  );
  await expect(page.getByRole("link", { name: "Sign in with CSK Hub (read-only)" })).toHaveAttribute(
    "href",
    "/api/auth/sign-in?returnTo=%2Fcsk-bookie%23staging",
  );
  await expect(page.getByRole("link", { name: "Sign in locally" })).toHaveCount(0);
});

test("operators are not shown the viewer-only infrastructure sign-in reminder", async ({ page }) => {
  await page.route("**/api/session", (route) =>
    route.fulfill({ json: { name: "operator-name", role: "operator", tools: operatorTools } }),
  );
  // The overview is still protected, so sign in locally for this browser fixture first.
  await page.request.get("/api/auth/sign-in", { maxRedirects: 0 });
  await page.goto("/csk-bookie");
  await expect(page.getByRole("heading", { name: "Bookie", exact: true })).toBeVisible();
  await expect(page.getByText("Grafana logs and graphs require infrastructure sign-in.")).toHaveCount(0);
});

test("the operator launcher links independent tools, even when the overview is unavailable", async ({ page }) => {
  await page.route("**/api/session", (route) =>
    route.fulfill({ json: { name: "operator-name", role: "operator", tools: operatorTools } }),
  );
  await page.route("**/api/overview", (route) => route.fulfill({ status: 503 }));
  await page.goto("/tools");
  const section = page.getByRole("region", { name: "Operator tools" });
  await expect(section).toBeVisible();
  await expect(
    section.getByText("Each tool requires its own GitHub sign-in. These are links, not live health checks."),
  ).toBeVisible();
  for (const tool of operatorTools) {
    const link = section.getByRole("link", { name: new RegExp(tool.name) });
    await expect(link).toHaveAttribute("href", tool.url);
  }
  await expect(section.getByRole("link")).toHaveCount(2);
  expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false);
});

test("viewer sees central feature health but never requests technical diagnostics", async ({ page }) => {
  await page.route("**/api/overview", (route) => {
    const overview = sampleOverview();
    const staging = overview.apps
      .find(({ id }) => id === "klokkylen")!
      .environments.find(({ environment }) => environment === "staging")!;
    staging.featureSource = { state: "fresh", checkedAt: overview.checkedAt };
    return route.fulfill({ json: overview });
  });
  const calls: string[] = [];
  await page.route("**/api/diagnostics/**", (route) => {
    calls.push(route.request().url());
    return route.fulfill({ json: { state: "unconfigured" } });
  });
  await page.goto("/klokkylen");
  await page.getByRole("link", { name: "Sign in locally" }).click();
  await expect(page.getByRole("heading", { name: "Klokkylen", exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "Storage diagnostics" })).toContainText("Read-only viewer access");
  await expect(page.getByRole("link", { name: "Tools", exact: true })).toHaveCount(0);
  await expect(page.locator("#staging").getByText("Direct API · collected", { exact: false })).toBeVisible();
  expect(calls).toEqual([]);
});

test("operator sees central snapshot and live counts, inventory is explicit and partial", async ({ page }) => {
  await page.route("**/api/session", (route) =>
    route.fulfill({ json: { name: "operator-name", role: "operator", tools: operatorTools } }),
  );
  const observed = "2026-12-29T06:00:00.000Z";
  const runtime = { appId: "klokkylen", environment: "staging", version: "1.1.0" };
  let checks = 0,
    scans = 0,
    counts = 0;
  const featureRequests: string[] = [];
  await page.route("**/api/overview", (route) => {
    const overview = sampleOverview();
    const app = overview.apps.find(({ id }) => id === "klokkylen")!;
    const staging = app.environments.find(({ environment }) => environment === "staging")!;
    app.environments.find(({ environment }) => environment === "production")!.featureSource = { state: "unconfigured" };
    staging.featureSource = { state: ++checks > 1 ? "stale" : "fresh", checkedAt: observed };
    if (checks === 1) staging.features = [{ feature: "database", state: "ok", checkedAt: observed }];
    return route.fulfill({ json: overview });
  });
  await page.route("**/api/diagnostics/klokkylen/**", (route) => {
    const [environment, kind] = new URL(route.request().url()).pathname.split("/").slice(-2);
    if (environment !== "staging") return route.fulfill({ json: { state: "unconfigured" } });
    const answer = (value: unknown, state = "fresh") => route.fulfill({ json: { state, fetchedAt: observed, value } });
    if (kind === "feature-health") {
      featureRequests.push(route.request().url());
      return route.fulfill({ status: 404 });
    }
    if (kind === "catalog")
      return answer({
        runtime,
        diagnostics: [
          { id: "storage", environments: ["staging"] },
          { id: "storage-inventory", environments: ["staging"] },
        ],
      });
    if (kind === "storage") {
      counts++;
      return answer({
        runtime,
        result: {
          state: "ok",
          checkedAt: observed,
          values: {
            cutoffMs: 0,
            liveCount: 7,
            nonLiveCount: 3,
            awaitingEligibilityCount: 2,
            eligibleCount: 1,
            retryDeferredCount: 1,
          },
        },
      });
    }
    scans++;
    return answer({
      runtime,
      result: {
        state: "partial",
        checkedAt: observed,
        values: {
          inventoryComplete: false,
          totalCount: null,
          totalBytes: null,
          observedCount: 2,
          observedBytes: 10,
          observedLiveCount: 1,
          observedLiveBytes: 7,
          observedNonLiveCount: 0,
          observedNonLiveBytes: 0,
          observedUnmatchedCount: 1,
          observedUnmatchedBytes: 3,
          observedUnmanagedCount: 0,
          observedUnmanagedBytes: 0,
        },
      },
    });
  });
  await page.request.get("/api/auth/sign-in", { maxRedirects: 0 });
  await page.clock.install();
  await page.goto("/klokkylen");
  const environment = page.locator("#staging");
  const card = environment.getByRole("region", { name: "Storage diagnostics" });
  const featureList = environment.getByRole("list", { name: "Feature health" });
  await expect(featureList.locator("li").filter({ hasText: "Database" })).toHaveCount(1);
  await expect(featureList.locator("li").filter({ hasText: "Public address" })).toHaveCount(0);
  await expect(environment.getByText("Direct API · collected", { exact: false }).first()).toBeVisible();
  await expect(card.getByText("Live files")).toBeVisible();
  await expect(card.getByText("Database counts observed", { exact: false })).toBeVisible();
  expect(scans).toBe(0);
  await page.clock.fastForward(31_000);
  await expect.poll(() => checks).toBeGreaterThan(1);
  await expect.poll(() => counts).toBeGreaterThan(1);
  await expect(environment.getByText("Direct API stale; showing Loki feature reports.", { exact: true })).toBeVisible();
  await expect(featureList.locator("li").filter({ hasText: "Public address" })).toBeVisible();
  await expect(featureList.locator("li").filter({ hasText: "Database" })).toHaveCount(1);
  expect(scans).toBe(0);
  await card.getByRole("button", { name: "Read bucket inventory" }).click();
  await expect(card.getByText("Partial inventory", { exact: false })).toBeVisible();
  await expect(card.getByText("Unknown", { exact: true })).toHaveCount(2);
  await expect(card.getByText("Observed subtotals only", { exact: false })).toBeVisible();
  await expect(card.getByText("Unmatched objects are not necessarily safe", { exact: false })).toBeVisible();
  expect(scans).toBe(1);
  expect(featureRequests).toEqual([]);
  await page
    .getByRole("navigation", { name: "Environment", exact: true })
    .getByRole("link", { name: /Production/ })
    .click();
  await expect(
    page.locator("#production").getByText("Direct API not configured; showing Loki feature reports."),
  ).toBeVisible();
  await expect(
    page.locator("#production").getByText("Not configured for this environment.", { exact: true }),
  ).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false);
});

test("centrally collected checks replace the log list, with no unsupported storage panel or mismatched-version success", async ({
  page,
}) => {
  await page.route("**/api/session", (route) =>
    route.fulfill({ json: { name: "operator-name", role: "operator", tools: operatorTools } }),
  );
  const observed = "2026-12-29T06:00:00.000Z";
  let checks = 0;
  const storageRequests: string[] = [];
  const featureRequests: string[] = [];
  await page.route("**/api/overview", (route) => {
    const overview = sampleOverview();
    const staging = overview.apps
      .find(({ id }) => id === "csk-bookie")!
      .environments.find(({ environment }) => environment === "staging")!;
    staging.featureSource = { state: ++checks === 1 ? "fresh" : "version_mismatch", checkedAt: observed };
    if (checks === 1) {
      staging.state = "failing";
      staging.features = [{ feature: "email", state: "failed", checkedAt: observed, reason: "timeout" }];
    }
    return route.fulfill({ json: overview });
  });
  await page.route("**/api/diagnostics/csk-bookie/**", (route) => {
    const [environment, kind] = new URL(route.request().url()).pathname.split("/").slice(-2);
    if (environment !== "staging") return route.fulfill({ json: { state: "unconfigured" } });
    const runtime = { appId: "csk-bookie", environment, version: "1.2.1" };
    if (kind === "catalog")
      return route.fulfill({ json: { state: "fresh", fetchedAt: observed, value: { runtime, diagnostics: [] } } });
    if (kind === "feature-health") {
      featureRequests.push(route.request().url());
      return route.fulfill({ status: 404 });
    }
    storageRequests.push(route.request().url());
    return route.fulfill({ status: 404 });
  });
  await page.request.get("/api/auth/sign-in", { maxRedirects: 0 });
  await page.clock.install();
  await page.goto("/csk-bookie");
  const staging = page.locator("#staging");
  const health = staging.getByRole("list", { name: "Feature health" });
  await expect(health.getByText("timeout")).toBeVisible();
  await expect(staging.getByText("Something fails")).toBeVisible();
  await expect(health.getByText("Database")).toHaveCount(0);
  await expect(staging.getByRole("region", { name: "Storage diagnostics" })).toContainText(
    "Storage diagnostics are not supported",
  );
  expect(storageRequests).toEqual([]);
  await page.clock.fastForward(31_000);
  await expect(
    staging.getByText("Direct API result is not verified for the running version", { exact: false }),
  ).toBeVisible();
  await expect(health.getByText("Database")).toBeVisible();
  await expect(health.getByText("timeout")).toHaveCount(0);
  expect(storageRequests).toEqual([]);
  expect(featureRequests).toEqual([]);
});

test("overview prefetch warms only permitted catalog and counts; no inventory or feature requests", async ({
  page,
}) => {
  await page.route("**/api/session", (route) =>
    route.fulfill({ json: { name: "operator-name", role: "operator", tools: operatorTools } }),
  );
  const requests: string[] = [];
  await page.route("**/api/overview", (route) => {
    const overview = sampleOverview();
    for (const app of overview.apps) {
      for (const status of app.environments) {
        status.featureSource = { state: "fresh", checkedAt: overview.checkedAt };
      }
    }
    return route.fulfill({ json: overview });
  });
  await page.route("**/api/diagnostics/**", (route) => {
    const [, , , appId, environment, kind] = new URL(route.request().url()).pathname.split("/");
    requests.push(`${appId}/${environment}/${kind}`);
    const status = sampleOverview()
      .apps.find(({ id }) => id === appId)!
      .environments.find((entry) => entry.environment === environment)!;
    const runtime = { appId, environment, version: status.version };
    const value =
      kind === "catalog"
        ? { runtime, diagnostics: [{ id: "storage", environments: [environment] }] }
        : {
            runtime,
            result: {
              state: "ok",
              checkedAt: new Date().toISOString(),
              values: {
                cutoffMs: 0,
                liveCount: 7,
                nonLiveCount: 0,
                awaitingEligibilityCount: 0,
                eligibleCount: 0,
                retryDeferredCount: 0,
              },
            },
          };
    return route.fulfill({ json: { state: "fresh", fetchedAt: new Date().toISOString(), value } });
  });
  await page.request.get("/api/auth/sign-in", { maxRedirects: 0 });
  await page.goto("/");
  await expect(page.getByRole("table")).toBeVisible();
  await expect.poll(() => requests.includes("klokkylen/staging/storage")).toBe(true);
  await page.getByRole("link", { name: "Klokkylen Staging: Works" }).click();
  await expect(page.getByRole("region", { name: "Storage diagnostics" }).getByText("Live files")).toBeVisible();
  expect(requests.filter((request) => request === "klokkylen/staging/catalog")).toHaveLength(1);
  expect(requests.filter((request) => request === "klokkylen/staging/storage")).toHaveLength(1);
  expect(
    requests.some(
      (request) =>
        request.includes("/production/") ||
        request.includes("/feature-health") ||
        request.includes("/storage-inventory"),
    ),
  ).toBe(false);
  await page.getByRole("link", { name: "Maintenance", exact: true }).click();
  await expect(page.getByRole("region", { name: "Maintenance command catalog" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Confirm and run" })).toHaveCount(0);
  await page.getByRole("link", { name: "Infrastructure", exact: true }).click();
  await expect(page.getByText("Monitoring sources")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false);
});

test("the public address can be down while authenticated diagnostic results remain visible", async ({ page }) => {
  await page.route("**/api/overview", (route) => {
    const overview = sampleOverview();
    const website = overview.apps.find(({ id }) => id === "chalmers-sangkor")!.environments[0]!;
    website.featureSource = { state: "fresh", checkedAt: overview.checkedAt };
    website.versionFromDiagnostics = true;
    return route.fulfill({ json: overview });
  });
  await page.goto("/chalmers-sangkor#production");
  await page.getByRole("link", { name: "Sign in locally" }).click();
  const prod = page.locator("#production");
  await expect(prod.getByText("Waits for the domain", { exact: true }).first()).toBeVisible();
  await expect(prod.getByText("Public reachability", { exact: true })).toBeVisible();
  await expect(prod.getByText("HTTP 404", { exact: true })).toBeVisible();
  await expect(prod.getByText("Diagnostic version 1.0.3")).toBeVisible();
  await expect(prod.getByText("Direct API", { exact: false })).toBeVisible();
  const database = prod.getByRole("list", { name: "Feature health" }).locator("li").filter({ hasText: "Database" });
  await expect(database).toBeVisible();
  await expect(database).toContainText("Works");
});

test("maintenance catalog, GitHub reauthorization and explicit confirmation never trigger a speculative write", async ({
  page,
}) => {
  const app = "klokkylen";
  const environment = "staging";
  const version = sampleOverview()
    .apps.find(({ id }) => id === app)!
    .environments.find((status) => status.environment === environment)!.version!;
  // Exercise the real authoritative overview shape: public health and direct diagnostics agree.
  await page.route("**/api/overview", (route) => {
    const overview = sampleOverview();
    const target = overview.apps
      .find(({ id }) => id === app)!
      .environments.find((status) => status.environment === environment)!;
    target.versionFromDiagnostics = true;
    target.featureSource = { state: "fresh", checkedAt: overview.checkedAt };
    return route.fulfill({ json: overview });
  });
  const command = {
    id: "storage-cleanup",
    group: "Storage",
    label: "Clean up eligible managed files",
    effect: "write",
    change: "Delete only expired managed files.",
    destructive: true,
    environments: [environment],
    parameters: [],
    metricKeys: ["deleted", "failed", "detached"],
  };
  const id = "12345678-1234-4123-8123-123456789abc";
  let authorized = false;
  let prepared = 0;
  let writes = 0;
  const intent = () => ({
    id,
    app,
    environment,
    expectedVersion: version,
    command,
    expiresAt: new Date(Date.now() + 300_000).toISOString(),
    state: authorized ? "ready" : "needs-authorization",
  });
  await page.route("**/api/session", (route) =>
    route.fulfill({ json: { name: "operator-name", role: "operator", tools: operatorTools } }),
  );
  await page.route("**/api/maintenance/**", async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path.startsWith("/api/maintenance/catalog/")) {
      expect(route.request().method()).toBe("GET");
      expect(path.endsWith("/production")).toBe(false);
      if (path !== `/api/maintenance/catalog/${app}/${environment}`)
        return route.fulfill({ json: { state: "unconfigured" } });
      return route.fulfill({
        json: { state: "available", catalog: { runtime: { appId: app, environment, version }, commands: [command] } },
      });
    }
    if (path === "/api/maintenance/intents") {
      prepared++;
      expect(route.request().postDataJSON()).toEqual({
        app,
        environment,
        expectedVersion: version,
        commandId: command.id,
      });
      return route.fulfill({ json: intent() });
    }
    if (path.endsWith("/execute")) {
      writes++;
      expect(authorized).toBe(true);
      expect(route.request().postDataJSON()).toEqual({ confirm: true });
      return route.fulfill({
        json: {
          state: "reported",
          report: {
            runtime: { appId: app, environment, version },
            commandId: command.id,
            requestId: id,
            outcome: "partial",
            startedAt: new Date().toISOString(),
            reportedAt: new Date().toISOString(),
            values: { deleted: 2, failed: 1, detached: 3 },
          },
        },
      });
    }
    expect(route.request().method()).toBe("GET");
    return route.fulfill({ json: intent() });
  });
  await page.route("**/api/auth/github/maintenance?*", (route) => {
    expect(new URL(route.request().url()).searchParams.get("intentId")).toBe(id);
    expect(prepared).toBe(1);
    expect(writes).toBe(0);
    authorized = true;
    return route.fulfill({ status: 303, headers: { location: "/maintenance#" + id } });
  });
  await page.request.get("/api/auth/sign-in", { maxRedirects: 0 });
  await page.goto("/maintenance");
  await expect(page.getByRole("region", { name: "Maintenance command catalog" })).toBeVisible();
  const applications = page.getByRole("group", { name: "Application" });
  const tiers = page.getByRole("group", { name: "Environment" });
  await applications.getByText("Klokkylen", { exact: true }).click();
  await expect(tiers.getByRole("radio", { name: "Staging" })).toBeChecked();
  await tiers.getByRole("radio", { name: "Staging" }).focus();
  await tiers.getByRole("radio", { name: "Staging" }).press("ArrowRight");
  await expect(tiers.getByRole("radio", { name: "Dev" })).toBeChecked();
  await expect(applications.getByRole("radio", { name: "Klokkylen" })).toBeChecked();
  await tiers.getByText("Staging", { exact: true }).click();
  await expect(page.getByRole("button", { name: "Prepare with GitHub" })).toBeVisible();
  await expect(tiers.getByRole("radio", { name: "Production" })).toHaveCount(0);
  expect(prepared).toBe(0);
  expect(writes).toBe(0);
  await page.getByRole("button", { name: "Prepare with GitHub" }).click();
  await expect(page.getByRole("region", { name: "Confirm maintenance command" })).toContainText(
    "Delete only expired managed files.",
  );
  await expect(page.getByRole("region", { name: "Confirm maintenance command" })).toContainText(version);
  expect(prepared).toBe(1);
  expect(authorized).toBe(true);
  await expect(page.getByRole("button", { name: "Confirm and run" })).toBeVisible();
  expect(writes).toBe(0);
  await page.getByRole("button", { name: "Confirm and run" }).click();
  const result = page.getByRole("region", { name: "Maintenance result" });
  await expect(result).toContainText("Outcome: partial");
  await expect(result).toContainText("Detached references");
  await expect(result).toContainText(id);
  expect(writes).toBe(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false);
});

test("viewers cannot read a maintenance catalog or prepare commands even by navigating directly", async ({ page }) => {
  let reads = 0;
  await page.route("**/api/maintenance/**", (route) => {
    reads++;
    return route.fulfill({ status: 403 });
  });
  await page.goto("/maintenance");
  await page.getByRole("link", { name: "Sign in locally" }).click();
  await expect(
    page.getByText("Read-only viewer access. These features require GitHub operator sign-in."),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Prepare with GitHub" })).toHaveCount(0);
  expect(reads).toBe(0);
});

test("operator reloads only the selected environment and sees the newly collected result", async ({ page }) => {
  await page.request.get("/api/auth/sign-in", { maxRedirects: 0 });
  await page.route("**/api/diagnostics/**", (route) => route.fulfill({ json: { state: "unconfigured" } }));
  await page.route("**/api/session", (route) =>
    route.fulfill({ json: { name: "operator", role: "operator", tools: operatorTools } }),
  );
  await page.route("**/api/health", (route) => route.fulfill({ json: { environment: "staging", version: "test" } }));
  let refreshed = false;
  const requests: string[] = [];
  await page.route("**/api/overview", (route) => {
    const overview = sampleOverview();
    const target = overview.apps
      .find(({ id }) => id === "klokkylen")!
      .environments.find(({ environment }) => environment === "staging")!;
    target.featureSource = { state: "fresh", checkedAt: overview.checkedAt };
    if (refreshed)
      target.features = [{ feature: "database", state: "failed", checkedAt: overview.checkedAt, reason: "timeout" }];
    return route.fulfill({ json: overview });
  });
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  await page.route("**/api/diagnostics/**/reload", async (route) => {
    requests.push(new URL(route.request().url()).pathname);
    expect(route.request().method()).toBe("POST");
    await pending;
    refreshed = true;
    await route.fulfill({ json: { state: "fresh", checkedAt: new Date().toISOString(), reused: false } });
  });
  await page.goto("/klokkylen#staging");
  await page.getByRole("button", { name: "Reload", exact: true }).click();
  await expect(page.getByRole("button", { name: "Reloading…" })).toBeDisabled();
  finish();
  await expect(page.getByText("Checks collected; cached observations may be reused.")).toBeVisible();
  await expect(page.getByRole("list", { name: "Feature health" }).getByText("timeout", { exact: true })).toBeVisible();
  expect(requests).toEqual(["/api/diagnostics/klokkylen/staging/feature-health/reload"]);
  await page
    .getByRole("navigation", { name: "Environment", exact: true })
    .getByRole("link", { name: /Production/ })
    .click();
  await expect(page.getByRole("button", { name: "Reload", exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false);
});

test("maintenance refuses mismatched versions, diagnostic-only evidence and missing public health", async ({
  page,
}) => {
  await page.request.get("/api/auth/sign-in", { maxRedirects: 0 });
  await page.route("**/api/session", (route) =>
    route.fulfill({ json: { name: "operator", role: "operator", tools: operatorTools } }),
  );
  await page.route("**/api/maintenance/**", (route) => route.fulfill({ json: { state: "unconfigured" } }));
  await page.route("**/api/overview", (route) => {
    const overview = sampleOverview();
    const targets = overview.apps.map((app) => app.environments.find((status) => status.environment === "staging")!);
    const [mismatch, diagnosticOnly, missing] = targets;
    Object.assign(mismatch!, {
      versionFromDiagnostics: true,
      featureSource: { state: "fresh" },
      publicHealth: { ok: true, version: "0.1.0" },
    });
    Object.assign(diagnosticOnly!, {
      versionFromDiagnostics: true,
      featureSource: { state: "fresh" },
      publicHealth: { ok: false },
    });
    Object.assign(missing!, { publicHealth: undefined, version: undefined });
    return route.fulfill({ json: overview });
  });
  await page.goto("/maintenance");
  const target = page.getByRole("group", { name: "Application" });
  await target.getByText("Hub", { exact: true }).click();
  await expect(
    page.getByText("Public health and diagnostic versions disagree. Commands cannot run until they match."),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Prepare with GitHub" })).toHaveCount(0);
  await target.getByText("Bookie", { exact: true }).click();
  await expect(page.getByText("The serving version is unknown or stale. Commands cannot run.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Prepare with GitHub" })).toHaveCount(0);
  await target.getByText("Website", { exact: true }).click();
  await expect(page.getByText("The serving version is unknown or stale. Commands cannot run.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Refresh status" })).toBeEnabled();
  await expect(page.getByRole("button", { name: "Prepare with GitHub" })).toHaveCount(0);
});

test("signed-out startup waits for provider options and never shows protected navigation", async ({ page }) => {
  let releaseProviders!: () => void;
  let releaseSession!: () => void;
  const providersGate = new Promise<void>((resolve) => {
    releaseProviders = resolve;
  });
  const sessionGate = new Promise<void>((resolve) => {
    releaseSession = resolve;
  });
  let providerRequested = false;
  let overviewRequests = 0;
  await page.route("**/api/session", async (route) => {
    await sessionGate;
    await route.fulfill({ status: 401 });
  });
  await page.route("**/api/auth/providers", async (route) => {
    providerRequested = true;
    await providersGate;
    await route.fulfill({ json: { hub: true, github: true, local: false } });
  });
  await page.route("**/api/overview", (route) => {
    overviewRequests++;
    return route.fulfill({ status: 401 });
  });
  await page.goto("/");
  await expect.poll(() => providerRequested).toBe(true);
  const sessionResponse = page.waitForResponse((response) => response.url().endsWith("/api/session"));
  releaseSession();
  await sessionResponse;
  await expect(page.getByRole("status")).toHaveText("Loading…");
  await expect(page.getByRole("heading", { name: "How the CSK apps are doing" })).toHaveCount(0);
  await expect(page.getByRole("navigation", { name: "Main navigation" })).toHaveCount(0);
  releaseProviders();
  await expect(page.getByRole("heading", { name: "How the CSK apps are doing" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Sign in with GitHub (operator)" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Sign in with CSK Hub (read-only)" })).toBeVisible();
  expect(overviewRequests).toBe(0);
});

test("overview compacts unambiguous statuses without losing their accessible names", async ({ page }) => {
  await page.route("**/api/overview", (route) => {
    const overview = sampleOverview();
    const target = overview.apps
      .find(({ id }) => id === "utantill")!
      .environments.find(({ environment }) => environment === "development")!;
    target.featureStatus = "not-yet-reported";
    return route.fulfill({ json: overview });
  });
  await page.goto("/");
  await page.getByRole("link", { name: "Sign in locally" }).click();
  const healthy = page.getByRole("link", { name: "Hub Production: Works" });
  const down = page.getByRole("link", { name: "Utantill Staging: Down" });
  await expect(healthy.locator('[title="Works"] .sr-only')).toHaveText("Works");
  await expect(down.locator('[title="Down"] .sr-only')).toHaveText("Down");
  await expect(page.locator('[title="Merged"] .sr-only')).toHaveText("Merged");
  await expect(page.getByText("No features have reported for this version in the last 11 minutes.")).toHaveCount(0);
  await page.getByRole("link", { name: "Utantill Dev: No reports" }).click();
  await expect(page.locator("#development").getByText("No reports", { exact: true })).toBeVisible();
  await expect(page.getByText("No features have reported for this version in the last 11 minutes.")).toHaveCount(0);
});
