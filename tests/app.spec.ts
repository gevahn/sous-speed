import { test, expect } from "@playwright/test";
test("manual water test", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await page.goto("/");
  await expect(page.locator("#start")).toBeDisabled();
  await page.locator("#mode").click();
  await expect(page.locator("#ns")).toHaveText("Online");
  await expect(page.locator("#ps")).toHaveText("Online");
  await page.locator("#start").click();
  await expect(page.locator("#state")).toHaveText("Running");
  await page.click("#c");
  await page.click("#plus");
  await page.click("#apply");
  await expect(page.locator("#read")).toHaveText("55.5°C");
  await page.setViewportSize({ width: 375, height: 812 });
  expect(await page.evaluate(() => document.body.scrollWidth)).toBe(375);
  await page.screenshot({ path: "test-results/mobile.png", fullPage: true });
  await page.click("#stop");
  await expect(page.locator("#state")).toHaveText("Idle");
  await page.setViewportSize({ width: 1260, height: 920 });
  await page.screenshot({ path: "test-results/web.png" });
  expect(errors).toEqual([]);
});
test("a zero-minute read can mean seconds remain", async ({ page }) => {
  await page.clock.install();
  await page.goto("/?mock=1");
  await page.getByText("Cooker timer", { exact: true }).click();
  await page.fill("#minutes", "1");
  await page.click("#timer");
  await page.clock.runFor(6000);
  await page.click("#check");
  await expect(page.locator("#remaining")).toContainText(
    "Under 1 minute or no active timer",
  );
});
test("offline reload", async ({ page, context }) => {
  await page.goto("/?mock=1");
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await context.setOffline(true);
  await page.reload();
  await expect(page.locator("#ns")).toHaveText("Online");
});

test("version button checks the installed offline build", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await page.click("#version");
  await expect(page.locator("#updateStatus")).toContainText("is up to date");
  await page.click("#dismissUpdate");
  await expect(page.locator("#updates")).toBeHidden();
});
