import { expect, test } from "@playwright/test";

test("sign in, see how everything is doing, and open an app", async ({ page }) => {
  const problems: string[] = [];
  page.on("console", (message) => {
    // The browser reports the 401 before signing in as an error.
    if (message.type() === "error" && !message.text().includes("401")) problems.push(message.text());
  });

  await page.goto("/");
  await page.getByRole("link", { name: "Sign in with CSK Hub" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Bookie has a problem in production");
  await expect(page.getByRole("img", { name: "Staging" })).toBeVisible();
  await expect(page.getByRole("link", { name: /Hub 1.5.0 to production/ })).toBeVisible();

  await page.getByRole("link", { name: "Bookie", exact: true }).click();
  await expect(page.getByText("ETIMEDOUT")).toBeVisible();
  const wide = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  expect(wide).toBe(false);

  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("link", { name: "Sign in with CSK Hub" })).toBeVisible();
  expect(problems).toEqual([]);
});

test("a link to an environment survives signing in", async ({ page }) => {
  await page.goto("/csk-bookie#development");
  await page.getByRole("link", { name: "Sign in with CSK Hub" }).click();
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
