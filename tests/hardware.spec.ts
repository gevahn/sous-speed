import { test, expect, type Page } from "@playwright/test";
async function sample(page: Page) {
  await page.clock.install();
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/?mock=1");
  await page.click("[data-page=cal]");
  await expect(page.locator("#nextTest")).toBeEnabled();
  await page.click("#nextTest");
  for (const i of [2, 3, 4]) {
    await page.click("#nextTest");
    await page.clock.runFor(8000);
    await expect(page.locator("#count")).toHaveText(i + " / 9");
  }
}
test("guided hardware run, automatic evidence and closure recovery", async ({
  page,
}) => {
  await sample(page);
  await expect(page.locator("#stageText")).toContainText(
    "140.0°F → 138.2°F → 140.0°F",
  );
  await page.click("#nextTest");
  await page.clock.runFor(12000);
  await expect(page.locator("#read")).toHaveText("138.2°F");
  await page.clock.runFor(21000);
  await expect(page.locator("#count")).toHaveText("5 / 9");
  await expect(page.locator("#testStatus")).toContainText(
    "The app stopped the Nano",
  );
  await expect(page.locator("#state")).toHaveText("Idle");
  await page.click("#nextTest");
  await page.clock.runFor(15000);
  await expect(page.locator("#testStatus")).toContainText("Under 1 minute");
  await expect(page.locator("#state")).toHaveText("Running");
  await page.clock.runFor(61000);
  await expect(page.locator("#count")).toHaveText("6 / 9");
  await expect(page.locator("#testStatus")).toContainText("Timer read 1 → 0");
  await page.click("#nextTest");
  await page.clock.runFor(760000);
  await expect(page.locator("#count")).toHaveText("8 / 9");
  await expect(page.locator("#state")).toHaveText("Idle");
  await expect(page.locator("#nextTest")).toContainText("Prepare 140.0°F");
  await page.click("#nextTest");
  await expect(page.locator("#target")).toHaveValue("140.0");
  await expect(page.locator("#state")).toHaveText("Idle");
  await page.click("#start");
  await page.clock.runFor(2000);
  await page.click("[data-page=cal]");
  await page.click("#nextTest");
  await expect(page.locator("#testStatus")).toContainText("Reading saved");
  await page.reload();
  await expect(page.locator("#outcome")).toBeVisible();
  await page.selectOption("#outcome", { index: 1 });
  await page.click("#nextTest");
  await expect(page.locator("#count")).toHaveText("9 / 9");
  await page.click(".evidence summary");
  await expect(page.locator("#historySteps")).toContainText("motor 300");
  await expect(page.locator("#historySteps")).toContainText("Timer read 1");
  const pending = page.waitForEvent("download");
  await page.click("#report");
  const file = await pending;
  expect(file.suggestedFilename()).toBe("hardware.txt");
  const report = await (
    await import("node:fs/promises")
  ).readFile(await file.path(), "utf8");
  expect(report).toContain("Recent timer events");
  expect(report).toContain("Hardware timer · First zero");
  expect(report).toContain("Hardware timer · Stop acknowledged");
  expect(report).toContain("600,57.70,");
  expect(await page.evaluate(() => document.body.scrollWidth)).toBe(375);
});
test("cancel prevents subsequent heating commands", async ({ page }) => {
  await sample(page);
  await page.click("#nextTest");
  await page.clock.runFor(5000);
  await page.click("#cancelTest");
  await page.clock.runFor(35000);
  await expect(page.locator("#state")).toHaveText("Idle");
  await expect(page.locator("#count")).toHaveText("4 / 9");
  await expect(page.locator("#read")).toHaveText("140.0°F");
});
test("live tests cannot proceed from old ticks or mock results", async ({
  page,
}) => {
  await page.goto("/");
  await page.evaluate(() => {
    localStorage.setItem(
      "sous-speed:v2:livechecks",
      JSON.stringify(Array(8).fill(true)),
    );
  });
  await page.reload();
  await page.click("[data-page=cal]");
  await expect(page.locator("#nextTest")).toBeDisabled();
  await expect(page.locator("#count")).toHaveText("0 / 9");
  await expect(page.locator("#pairNano")).toBeEnabled();
});
test("invalid evidence cannot count as completed hardware checks", async ({
  page,
}) => {
  await page.goto("/?mock=1");
  await page.evaluate(() => {
    localStorage.setItem(
      "sous-speed:v2:demoguide",
      JSON.stringify({
        pair: "mock",
        results: Array(9).fill(null),
        frames: [],
      }),
    );
  });
  await page.reload();
  await page.click("[data-page=cal]");
  await expect(page.locator("#count")).toHaveText("0 / 9");
  await expect(page.locator("#testStatus")).toContainText("could not be read");
});
test("hiding during a heating check requests stop and preserves previous steps", async ({
  page,
}) => {
  await sample(page);
  await page.click("#nextTest");
  await page.clock.runFor(5500);
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { value: true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.clock.runFor(30000);
  await expect(page.locator("#state")).toHaveText("Idle");
  await expect(page.locator("#count")).toHaveText("4 / 9");
  await expect(page.locator("#read")).toHaveText("140.0°F");
});
test("disconnected probe interrupts the sampling window", async ({ page }) => {
  await page.clock.install();
  await page.goto("/?mock=1");
  await page.click("[data-page=cal]");
  await page.click("#nextTest");
  await page.click("#nextTest");
  await page.clock.runFor(2000);
  await page.click("#probe");
  await page.clock.runFor(15000);
  await expect(page.locator("#count")).toHaveText("1 / 9");
  await expect(page.locator("#nextTest")).toBeDisabled();
  await expect(page.locator("#testStatus")).toContainText("again");
});

test("calibration uses one display scale and records prior observations separately", async ({
  page,
}) => {
  await page.goto("/?mock=1");
  await page.click("[data-page=cal]");
  const live = page.locator("#liveTest");
  await expect(live).toHaveText(/Nano .*°F · Probe .*°F · Set 131.0°F/);
  await page.click("#c");
  await expect(live).toHaveText(/Nano .*°C · Probe .*°C · Set 55.0°C/);
  await page.click("#nextTest");
  page.once("dialog", (d) => d.dismiss());
  await page.click("#alreadyDone");
  await expect(page.locator("#count")).toHaveText("1 / 9");
  page.once("dialog", (d) => d.accept("Ice bath 0.2°C"));
  await page.click("#alreadyDone");
  await page.reload();
  await page.click("[data-page=cal]");
  await expect(page.locator("#count")).toHaveText("2 / 9");
  await expect(live).toHaveText(/Nano .*°C · Probe .*°C · Set 55.0°C/);
  await page.click(".evidence summary");
  await expect(page.locator("#historySteps")).toContainText(
    "Manually confirmed · Ice bath 0.2°C",
  );
  await expect(page.locator("#state")).toHaveText("Idle");
});
