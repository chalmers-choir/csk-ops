import { expect, test } from "@playwright/test";

test("public browser exception reaches the server without cookies or private details", async ({ page }) => {
  let reports = 0;
  page.on("request", (request) => {
    if (request.url().endsWith("/api/browser-errors")) reports++;
  });
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "How the CSK apps are doing" })).toBeVisible();
  expect(reports).toBe(0);
  const report = page.waitForResponse((response) => response.url().endsWith("/api/browser-errors"));
  await page.evaluate(() => {
    setTimeout(() => {
      throw new TypeError("private example: not a payload field");
    }, 0);
  });
  const response = await report;
  expect(response.status()).toBe(204);
  const request = response.request();
  expect(request.postDataJSON().kind).toBe("TypeError");
  expect(Object.keys(request.postDataJSON()).every((key) => ["kind", "asset", "line", "column"].includes(key))).toBe(
    true,
  );
  expect(request.postData()).not.toContain("private example");
  expect((await request.allHeaders()).cookie).toBeUndefined();
});

test("unexpected route rendering errors use the same sanitized reporter", async ({ page }) => {
  await page.route("**/api/overview", (route) => route.fulfill({ json: {} }));
  await page.goto("/");
  const report = page.waitForResponse((response) => response.url().endsWith("/api/browser-errors"));
  await page.getByRole("link", { name: "Sign in locally" }).click();
  const response = await report;
  expect(response.status()).toBe(204);
  expect(response.request().postDataJSON().kind).toBe("TypeError");
  expect((await response.request().allHeaders()).cookie).toBeUndefined();
});
