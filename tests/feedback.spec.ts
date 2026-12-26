import { test, expect, type Page } from "@playwright/test";
async function open(page: Page) {
  await page.clock.install();
  await page.goto("/?mock=1");
  await page.setViewportSize({ width: 375, height: 812 });
  await expect(page.locator("#ns")).toHaveText("Online");
}
async function start(page: Page) {
  await page.click("[data-page=cook]");
  await page.selectOption("#method", "Automatic");
  await page.click("#begin");
  await expect(page.locator("#state")).toHaveText("Running");
  await expect(page.locator("#phase")).toHaveText("Preheat");
}
test("calibration and local history", async ({ page }) => {
  await open(page);
  await page.click("[data-page=cal]");
  await page.click("#nextTest");
  await page.fill("#notes", "test notes");
  await page.reload();
  await page.click("[data-page=cal]");
  await expect(page.locator("#count")).toHaveText("1 / 9");
  await expect(page.locator("#notes")).toHaveValue("test notes");
  await page.fill("#name", "Pot A");
  await page.click("#heat");
  await expect(page.locator("#state")).toHaveText("Running");
  await page.clock.runFor(160000);
  await expect(page.locator("#cool")).toBeEnabled();
  await page.click("#cool");
  await page.clock.runFor(160000);
  await expect(page.locator("#pots")).toContainText("Pot A");
  await expect(page.locator("#state")).toHaveText("Idle");
  await page.click("[data-page=logs]");
  await expect(page.locator("#history")).toContainText("Pot A");
});
test("feedback reaches Hold and never reboosts", async ({ page }) => {
  await open(page);
  await start(page);
  await page.clock.runFor(120000);
  await page.click("#insert");
  await page.clock.runFor(180000);
  await expect(page.locator("#phase")).toHaveText("Hold");
  await expect(page.locator("#read")).toHaveText("131.0°F");
  await page.click("#finish");
  await expect(page.locator("#state")).toHaveText("Idle");
});
test("reload restores target only", async ({ page }) => {
  await open(page);
  await start(page);
  await page.reload();
  await expect(page.locator("#resume")).toBeVisible();
  await expect(page.locator("#state")).toHaveText("Idle");
  await expect(page.locator("#read")).toHaveText("131.0°F");
});
test("probe dropout lowers target and pauses", async ({ page }) => {
  await open(page);
  await start(page);
  await page.click("#probe");
  await page.clock.runFor(32000);
  await expect(page.locator("#alarm")).toContainText("probe");
  await expect(page.locator("#phase")).toHaveText("Paused");
  await expect(page.locator("#read")).toHaveText("131.0°F");
});
test("knob change suspends further writes", async ({ page }) => {
  await open(page);
  await start(page);
  await page.click("#dial");
  await expect(page.locator("#alarm")).toContainText("manually");
  await page.click("#dismiss");
  await page.clock.runFor(15000);
  await expect(page.locator("#read")).toHaveText("129.2°F");
  await expect(page.locator("#phase")).toHaveText("Paused");
});
test("backgrounding sends target and requires confirmation", async ({
  page,
}) => {
  await open(page);
  await start(page);
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { value: true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(page.locator("#alarm")).toContainText("hidden");
  await expect(page.locator("#read")).toHaveText("131.0°F");
  await expect(page.locator("#phase")).toHaveText("Paused");
});
test("shadow waits for a manual change", async ({ page }) => {
  await open(page);
  await page.click("[data-page=cook]");
  await page.click("#begin");
  await expect(page.locator("#state")).toHaveText("Idle");
  await page.click("#dial");
  await expect(page.locator("#state")).toHaveText("Running");
  await page.clock.runFor(120000);
  await page.click("#insert");
  await page.clock.runFor(180000);
  await expect(page.locator("#phase")).toHaveText("Hold");
  await expect(page.locator("#read")).toHaveText("135.5°F");
  await page.click("#finish");
  await expect(page.locator("#state")).toHaveText("Running");
});
test("S3 cooker loss alarms and reconnects at target without resuming boost", async ({
  page,
}) => {
  await open(page);
  await start(page);
  await page.click("#loss");
  await expect(page.locator("#alarm")).toContainText("disconnected");
  await page.clock.runFor(6000);
  await expect(page.locator("#read")).toHaveText("131.0°F");
  await expect(page.locator("#phase")).toHaveText("Paused");
});
test("constant reference logs depth data without sending heat commands", async ({
  page,
}) => {
  await open(page);
  await page.click("[data-page=cook]");
  await page.selectOption("#method", "Constant reference");
  await page.fill("#target", "100");
  await page.click("#begin");
  await page.click("#insert");
  await page.clock.runFor(40000);
  await expect(page.locator("#profile")).toContainText("fit error");
  await expect(page.locator("#state")).toHaveText("Idle");
  await page.click("#finish");
  await page.click("[data-page=logs]");
  await expect(page.locator("#history")).toContainText("Constant reference");
});
test("steak preset selects the planner setup and requires a matching live calibration", async ({
  page,
}) => {
  await open(page);
  await page.click("[data-page=cook]");
  await page.selectOption("#preset", "steak");
  await expect(page.locator("#target")).toHaveValue("130.0");
  await expect(page.locator("#thickness")).toHaveValue("1.5");
  await expect(page.locator("#litres")).toHaveValue("10");
  await expect(page.locator("#limits")).toContainText("141.3°F");
  await page.click("#begin");
  await expect(page.locator("#suggest")).toHaveText("141.3°F");
  await expect(page.locator("#state")).toHaveText("Idle");
  await page.click("#finish");
  await page.goto("/");
  await page.click("[data-page=cook]");
  await page.selectOption("#preset", "steak");
  await expect(page.locator("#begin")).toBeDisabled();
  await expect(page.locator("#limits")).toContainText("Calibrate a 10 L");
});
