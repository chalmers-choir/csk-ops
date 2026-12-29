import { expect, test } from "@playwright/test";
import { operatorTools } from "../../apps/api/src/operator-tools";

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

  await page.getByRole("link", { name: "Bookie", exact: true }).click();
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
  await expect(page.locator("#development")).toBeInViewport({ ratio: 0.9 });

  const logs = await page.locator("#development").getByRole("link", { name: "Logs" }).getAttribute("href");
  expect(new URL(logs!).searchParams.get("panes")).toContain('{stack=\\"csk-bookie-dev\\"}');
  await expect(page.locator("#production").getByRole("link", { name: "14" })).toBeVisible();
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
  await page.getByRole("link", { name: "Utantill", exact: true }).click();
  const development = page.locator("#development");
  await expect(
    development.getByText("No reports for the running version yet; older results are not current."),
  ).toBeVisible();
  await expect(development.getByText("Previous versions (not current)")).toBeVisible();
  await page.getByRole("link", { name: "All apps" }).click();
  await page.getByRole("link", { name: "Klokkylen", exact: true }).click();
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
  await page.goto("/");
  const section = page.getByRole("region", { name: "Operator tools" });
  await expect(section).toBeVisible();
  await expect(
    section.getByText("Each tool requires its own GitHub sign-in. These are links, not live health checks."),
  ).toBeVisible();
  for (const tool of operatorTools) {
    const link = section.getByRole("link", { name: new RegExp(tool.name) });
    await expect(link).toHaveAttribute("href", tool.url);
    if (tool.onDemand) await expect(link.getByText("On demand", { exact: true })).toBeVisible();
  }
  await expect(section.getByRole("link", { name: /Drizzle Gateway: production/i })).toHaveCount(0);
  await expect(section.getByText("Gateway may be stopped or not configured.", { exact: false })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false);
});
