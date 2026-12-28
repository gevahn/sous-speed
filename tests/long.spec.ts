import { expect, test } from "@playwright/test";
test.beforeEach(async ({ page }) => {
  await page.clock.install();
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/?mock=1&long=1");
  await expect(page.locator("#holdStart")).toBeEnabled();
});
test("shank preset locks a chosen channel, counts after warmup and alerts without stopping", async ({
  page,
}) => {
  await expect(page.locator("#holdTarget")).toHaveValue("155.0");
  await expect(page.locator("#holdHours")).toHaveValue("24");
  await expect(page.locator("#boost")).toBeHidden();
  await page.selectOption("#holdSensor", "2");
  await page.fill("#holdHours", "0.25");
  await page.click("#holdStart");
  await expect(page.locator("#holdPin")).toHaveText("Locked T3");
  await expect(page.locator("#read")).toHaveText("154.9°F");
  await page.clock.runFor(120000);
  await expect(page.locator("#heldTime")).toHaveText("00:00:00");
  await page.clock.runFor(1250000);
  await expect(page.locator("#alarm")).toContainText("keep holding");
  await expect(page.locator("#state")).toHaveText("Running");
  await page.click("#dismiss");
  await page.clock.runFor(35000);
  await expect(page.locator("dialog")).not.toBeVisible();
  await expect(page.locator("#holdPhase")).toHaveText("Holding");
  await page.click("#stop");
  await expect(page.locator("#state")).toHaveText("Idle");
  await page.click("[data-page=logs]");
  await expect(page.locator("#history")).toContainText("at temperature");
  await page.locator("#history summary").click();
  await expect(page.locator("#history ol")).toContainText("keep holding");
  await page.getByRole("button", { name: "Graph" }).click();
  await expect(page.locator("#history canvas")).toBeVisible();
});
test("probe drop uses live bath and model until the original sensor returns", async ({
  page,
}) => {
  await page.click("#holdStart");
  await page.clock.runFor(470000);
  await page.click("#probe");
  const before = await page.textContent("#heldTime");
  expect(before).not.toBe("00:00:00");
  await page.clock.runFor(45000);
  await expect(page.locator("#holdPhase")).toHaveText("Estimating");
  await expect(page.locator("#holdCoreLabel")).toHaveText("Estimated core");
  await expect(page.locator("#core")).toContainText("—");
  await expect(page.locator("#heldTime")).not.toHaveText(before!);
  await expect(page.locator("#holdSplit")).toContainText(before! + " measured");
  await expect(page.locator("dialog")).not.toBeVisible();
  await page.click("#probe");
  await page.clock.runFor(11000);
  await expect(page.locator("#holdPhase")).toHaveText("Monitoring");
  await expect(page.locator("#holdStart")).toBeHidden();
  await expect(page.locator("#holdSplit")).not.toContainText(
    before! + " measured",
  );
  await page.reload();
  await expect(page.locator("#holdPhase")).toHaveText("Paused");
  await expect(page.locator("#state")).toHaveText("Idle");
  await expect(page.locator("#holdStart")).toBeDisabled();
  await expect(page.locator("#heldTime")).not.toHaveText("00:00:00");
});
test("long cook converts units, validates input and pauses on hidden page", async ({
  page,
}) => {
  await page.click("#c");
  await expect(page.locator("#holdTarget")).toHaveValue("68.3");
  await page.fill("#holdHours", "0");
  await expect(page.locator("#holdStart")).toBeDisabled();
  await page.fill("#holdHours", "24");
  await page.click("#holdStart");
  await expect(page.locator("#state")).toHaveText("Running");
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { value: true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(page.locator("#holdPhase")).toHaveText("Paused");
  await expect(page.locator("#alarm")).toContainText("Page hidden");
  await expect(page.locator("#state")).toHaveText("Running");
});
test("attach to a running bath with no setpoint or start command", async ({
  page,
}) => {
  await page.click("[data-page=manual]");
  await page.fill("#target", "155");
  await page.click("#start");
  await page.clock.runFor(5000);
  await page.click("[data-page=cook]");
  await expect(page.locator("#holdStart")).toContainText(
    "Monitor running bath",
  );
  await page.click("#diagLink");
  const commands = async () =>
    page
      .locator("pre")
      .evaluate(
        (e) =>
          e
            .textContent!.split("\n")
            .filter((s) => / TX 01 .. (03|0a|10) /.test(s)).length,
      );
  // The details toggle event populates the diagnostics panel asynchronously.
  await expect(page.locator("pre")).toContainText("Diagnostics");
  const before = await commands();
  expect(before).toBeGreaterThanOrEqual(2);
  await page.click("#holdStart");
  await expect(page.locator("#holdPhase")).toHaveText("Warming");
  expect(await commands()).toBe(before);
  await page.click("#stop");
});
test("losing the Nano while estimating pauses and saves the mixed timer", async ({
  page,
}) => {
  await page.click("#holdStart");
  await page.clock.runFor(470000);
  await page.click("#probe");
  await page.clock.runFor(20000);
  await expect(page.locator("#holdPhase")).toHaveText("Estimating");
  const total = await page.textContent("#heldTime");
  await page.locator("#loss").evaluate((e: HTMLButtonElement) => e.click());
  await expect(page.locator("#holdPhase")).toHaveText("Paused");
  await page.clock.runFor(30000);
  await expect(page.locator("#heldTime")).toHaveText(total!);
  await expect(page.locator("#holdSplit")).toContainText("estimated");
});
test("a goal reached during probe loss is labeled and never stops the Nano", async ({
  page,
}) => {
  await page.fill("#holdHours", "0.25");
  await page.click("#holdStart");
  await page.clock.runFor(470000);
  await page.click("#probe");
  await page.clock.runFor(65000);
  await expect(page.locator("#alarm")).toContainText("Probe offline");
  await page.click("#dismiss");
  await page.clock.runFor(900000);
  await expect(page.locator("#alarm")).toContainText("estimated goal reached");
  await expect(page.locator("#state")).toHaveText("Running");
  await expect(page.locator("#holdTimeLabel")).toContainText(
    "includes estimates",
  );
  await page.click("#dismiss");
  await page.click("#stop");
  await page.click("[data-page=logs]");
  await expect(page.locator("#history")).toContainText("estimated");
});

test("low power keeps monitoring across visibility changes and resumes with fresh readings", async ({
  page,
}) => {
  await page.check("#holdSlow");
  await page.click("#holdStart");
  await page.clock.runFor(470000);
  const before = await page.innerText("#heldTime");
  const hidden = async (value: boolean) =>
    page.evaluate((value) => {
      Object.defineProperty(document, "hidden", { value, configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
    }, value);
  await hidden(true);
  await page.clock.runFor(60000);
  await hidden(false);
  await page.clock.runFor(15000);
  await expect(page.locator("#holdPhase")).toHaveText("Monitoring");
  await expect(page.locator("#heldTime")).not.toHaveText(before);
  await expect(page.locator("dialog")).not.toBeVisible();
  await page.uncheck("#holdSlow");
  await hidden(true);
  await expect(page.locator("#holdPhase")).toHaveText("Paused");
});
