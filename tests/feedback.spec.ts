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
  await expect(page.locator("#coolPhase")).toHaveText("Measuring");
  // The simulated Nano floors commands to tenths of a degree Celsius.
  await expect(page.locator("#read")).toHaveText("119.8°F");
  await page.clock.runFor(160000);
  await expect(page.locator("#pots")).toContainText("Pot A");
  await expect(page.locator("#state")).toHaveText("Idle");
  await expect(page.locator("#fit")).toContainText("Saved Pot A");
  await expect(page.locator("#fit")).toContainText("Stop acknowledged");
  await page.click("[data-page=logs]");
  await expect(page.locator("#history")).toContainText("Pot A");
  await page.reload();
  await page.click("[data-page=logs]");
  const graph = page.getByRole("button", { name: "Graph", exact: true });
  await graph.click();
  await expect(page.locator("#history canvas")).toBeVisible();
  await expect(page.locator("#history")).toContainText("Peak bath");
  await expect(page.locator("#history .legend")).toHaveText("BathSetpoint");
  await page
    .locator("#history")
    .screenshot({ path: "test-results/session.png" });
  await graph.click();
  await expect(page.locator("#history canvas")).toHaveCount(0);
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

test("pot calibration explains blockers and runs without probe, checklist or name", async ({
  page,
}) => {
  await open(page);
  await page.click("#probe");
  await page.click("[data-page=cal]");
  await expect(page.locator("#count")).toHaveText("0 / 9");
  await page.fill("#volume", "5");
  await expect(page.locator("#heat")).toBeDisabled();
  await expect(page.locator("#fit")).toContainText("6–12 L");
  await page.fill("#volume", "10");
  await page.check("#fan");
  await page.click("#start");
  await expect(page.locator("#fit")).toContainText("Stop the Nano");
  await page.click("#potStop");
  await page.clock.runFor(2000);
  await expect(page.locator("#heat")).toBeEnabled();
  await page.locator("#cooldown").screenshot({ path: "test-results/pot.png" });
  await page.click("#heat");
  await page.clock.runFor(320000);
  await expect(page.locator("#state")).toHaveText("Idle");
  await expect(page.locator("#pots")).toContainText(
    "12 qt tub · 10 L · open · fan",
  );
  await expect(page.locator("#count")).toHaveText("0 / 9");
  await expect(page.locator("#pots")).toContainText(
    "Controller uses 3.00°F/min",
  );
  await expect(page.locator("#review")).toBeDisabled();
});
test("pot calibration requests stop on backgrounding", async ({ page }) => {
  await open(page);
  await page.click("[data-page=cal]");
  await page.click("#heat");
  await expect(page.locator("#state")).toHaveText("Running");
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { value: true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.clock.runFor(3000);
  await expect(page.locator("#state")).toHaveText("Idle");
  await expect(page.locator("#pots")).toBeEmpty();
});
test("disconnected cooldown links to the cooker", async ({ page }) => {
  await page.goto("/");
  await page.click("[data-page=cal]");
  await expect(page.locator("#heat")).toBeDisabled();
  await expect(page.locator("#fit")).toContainText("Connect the Nano");
  await expect(page.locator("#potConnect")).toBeVisible();
});
