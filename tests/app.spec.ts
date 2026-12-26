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

test("damaged local data leaves valid baths and logs usable", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await page.addInitScript(() => {
    const key = "sous-speed:v2:demo";
    const bath = {
      container: "Tub",
      litres: 10,
      fan: true,
      lid: false,
      sleeve: false,
      rate: 0.5,
      gradient: 0,
    };
    localStorage.setItem(key + "notes", "{");
    localStorage.setItem(
      key + "baths2",
      JSON.stringify({
        good: bath,
        bad: { ...bath, rate: "1" },
        broken: null,
        constructor: bath,
      }),
    );
    localStorage.setItem(key + "selected2", JSON.stringify("bad"));
    localStorage.setItem(
      key + "history",
      JSON.stringify([
        null,
        { id: "2026-01-01", title: "broken", lines: [1] },
        {
          id: "2026-01-01",
          title: "Valid log",
          lines: ["time,bath", "2026-01-01,55"],
        },
      ]),
    );
  });
  await page.goto("/?mock=1");
  await expect(page.locator("#pot option")).toHaveText([
    "Uncalibrated",
    "good",
  ]);
  await expect(page.locator("#pot")).toHaveValue("");
  await page.click("[data-page=logs]");
  await expect(page.locator("#history .entry")).toHaveCount(1);
  await page.locator("#history").getByText("Graph").click();
  await expect(page.locator("#history")).toContainText("Peak bath 131.0°F");
  expect(errors).toEqual([]);
});

test("blocked browser storage still allows simulation", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "localStorage", {
      get() {
        throw new DOMException("Blocked", "SecurityError");
      },
    });
  });
  await page.goto("/?mock=1");
  await expect(page.locator("#ns")).toHaveText("Online");
  await page.click("#c");
  await expect(page.getByText(/Storage is full or unavailable/)).toBeVisible();
});
