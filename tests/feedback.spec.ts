import { test, expect, type Page } from "@playwright/test";
async function open(page: Page) {
  await page.clock.install();
  await page.goto("/?mock=1");
  await page.setViewportSize({ width: 375, height: 812 });
  await expect(page.locator("#ns")).toHaveText("Online");
}
async function start(page: Page) {
  await page.click("[data-page=cook]");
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
  await expect(page.locator("#pinStatus")).toContainText("Locked T");
  await page.clock.runFor(180000);
  await expect(page.locator("#phase")).toHaveText("Hold");
  await expect(page.locator("#read")).toHaveText("131.0°F");
  await page.click("#stop");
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
test("Cook only offers automatic control and logs the mode", async ({
  page,
}) => {
  await open(page);
  await page.click("[data-page=cook]");
  await expect(page.locator("#method")).toHaveCount(0);
  await expect(page.locator("#begin")).toHaveText("Start automatic");
  await page.click("#begin");
  await expect(page.locator("#state")).toHaveText("Running");
  await page.click("#stop");
  await expect(page.locator("#state")).toHaveText("Idle");
  await page.click("[data-page=logs]");
  await expect(page.locator("#history")).toContainText("Automatic");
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
test("steak preset selects the planner setup and requires a matching live calibration", async ({
  page,
}) => {
  await open(page);
  await page.click("[data-page=cook]");
  await page.selectOption("#preset", "steak");
  await expect(page.locator("#target")).toHaveValue("130.0");
  await expect(page.locator("#thickness")).toHaveValue("1.5");
  await expect(page.locator("#litres")).toHaveValue("10");
  await expect(page.locator("#limits")).toContainText("138.5°F");
  await page.click("#begin");
  await expect(page.locator("#suggest")).toHaveText("138.5°F");
  await expect(page.locator("#state")).toHaveText("Running");
  await page.click("#stop");
  await page.goto("/");
  await page.click("[data-page=cook]");
  await expect(page.locator("#method")).toHaveCount(0);
  await expect(page.locator("#checksNeeded")).toContainText("hardware checks");
  await page.selectOption("#preset", "steak");
  await expect(page.locator("#begin")).toHaveText("Start automatic");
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
  await page.click("[data-page=manual]");
  await page.click("#start");
  await page.click("[data-page=cal]");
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
  await expect(page.locator("#review")).toHaveCount(0);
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
test("lock a core channel through reconnect, Hold and target-only resume", async ({
  page,
}) => {
  await open(page);
  await start(page);
  await page.clock.runFor(120000);
  await page.click("#channel4");
  await expect(page.locator("#insert")).toContainText("Lock T5");
  await page
    .locator("#corePanel")
    .screenshot({ path: "test-results/lock.png" });
  await page.click("#insert");
  await expect(page.locator("#channel0")).toBeDisabled();
  await expect(page.locator("#lockState")).toHaveText("Locked T5");
  await expect(page.locator(".tabs + #instruments #dot4")).toHaveClass(
    /pinned/,
  );
  await expect(page.locator("#dot0")).toHaveClass(/cold/);
  await expect(page.locator("#coldSpot")).toContainText("Coldest T1");
  await page.click("[data-page=manual]");
  await expect(page.locator(".tabs + #instruments #pinStatus")).toHaveText(
    "Locked T5",
  );
  await page.click("#c");
  await expect(page.locator("#coldSpot")).toContainText("°C");
  await expect(page.locator("#mapLock")).toContainText("°C");
  const handle = await page.locator("#probeMap rect").boundingBox();
  const t7 = await page.locator("#dot6 .spot").boundingBox();
  const t8 = await page.locator("#dot7 .spot").boundingBox();
  expect(t7!.x + t7!.width).toBeLessThan(handle!.x);
  expect(t8!.x).toBeGreaterThan(handle!.x);
  expect(t8!.x + t8!.width).toBeLessThan(handle!.x + handle!.width);
  await page
    .locator("#instruments")
    .screenshot({ path: "test-results/map.png" });
  await page.click("[data-page=cook]");
  await page.click("#probe");
  await page.clock.runFor(3000);
  await expect(page.locator("#coreHelp")).toContainText("unavailable");
  await expect(page.locator("#probeDots .cold")).toHaveCount(0);
  await page.click("#probe");
  await page.clock.runFor(180000);
  await expect(page.locator("#sensor")).toContainText("Locked T5");
  await expect(page.locator("#phase")).toHaveText("Hold");
  await page.reload();
  await page.clock.runFor(3000);
  await expect(page.locator("#resumeButton")).toContainText("T5");
  await page.click("#resumeButton");
  await expect(page.locator("#lockState")).toHaveText("Locked T5");
  await page.clock.runFor(5000);
  await page.click("#stop");
  await expect(page.locator("#corePanel")).toBeHidden();
  const history = await page.evaluate(() =>
    JSON.parse(localStorage.getItem("sous-speed:v2:demohistory")!),
  );
  for (const h of history) {
    const rows = h.lines.slice(1).map((line: string) => line.split(","));
    const col = h.lines[0].split(",").indexOf("lockedCoreSensor");
    expect(rows.filter((r: string[]) => r[col]).length).toBeGreaterThan(0);
    for (const row of rows)
      if (row[col] && row[9]) expect([row[9], row[col]]).toEqual(["5", "5"]);
  }
  await page.click("#begin");
  await expect(page.locator("#lockState")).toContainText("Suggested");
});
test("repeat cook keeps recipe separate from manual, and Stop follows navigation", async ({
  page,
}) => {
  await open(page);
  await page.fill("#target", "145");
  await page.click("[data-page=cook]");
  await expect(page.locator("#start")).toBeHidden();
  await expect(page.locator("#target")).toHaveValue("131.0");
  await page.selectOption("#cut", "filet");
  await page.fill("#thickness", "1.7");
  await page.locator("#boost").press("End");
  await page.click("#begin");
  await expect(page.locator("#recipe")).toBeHidden();
  await expect(page.locator("#liveBath")).toContainText("°F");
  await page.click("[data-page=logs]");
  await expect(page.locator("#stop")).toBeVisible();
  await page.click("#stop");
  await page.reload();
  await page.click("[data-page=cook]");
  await expect(page.locator("#state")).toHaveText("Idle");
  await expect(page.locator("#cut")).toHaveValue("filet");
  await expect(page.locator("#thickness")).toHaveValue("1.7");
  await expect(page.locator("#boost")).toHaveValue("18");
  await expect(page.locator("#begin")).toBeEnabled();
});
test("manual start rejects blank targets and cannot take over feedback", async ({
  page,
}) => {
  await open(page);
  await page.fill("#target", "");
  await expect(page.locator("#start")).toBeDisabled();
  await page.fill("#target", "140");
  await expect(page.locator("#start")).toBeEnabled();
  await start(page);
  await page.click("[data-page=manual]");
  for (const id of ["timer", "check", "start", "apply"])
    await expect(page.locator("#" + id)).toBeDisabled();
  await page.click("#stop");
});
test("invalid saved setups never become recovery writes", async ({ page }) => {
  await page.addInitScript(() => {
    for (const key of ["active", "pending"])
      localStorage.setItem(
        "sous-speed:v2:demo" + key,
        JSON.stringify({ target: 999 }),
      );
  });
  await open(page);
  await expect(page.locator("#resume")).toContainText("unreadable");
  await expect(page.locator("#resumeButton")).toBeHidden();
  await expect(page.locator("#state")).toHaveText("Idle");
});
test("live home guides connection and remembers the preferred tab", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator("#cook")).toBeVisible();
  await expect(page.locator("#goChecks")).toHaveText("Connect cooker");
  await page.click("[data-page=manual]");
  await page.reload();
  await expect(page.locator("#start")).toBeVisible();
});

test("food added before preheat locks the channel and keeps feedback active", async ({
  page,
}) => {
  await open(page);
  await start(page);
  await expect(page.locator("#insert")).toContainText("Already in bath");
  const initial = await page.innerText("#read");
  await page.click("#channel2");
  await page.click("#insert");
  await expect(page.locator("#phase")).toHaveText("Boost");
  await expect(page.locator("#read")).toHaveText(initial);
  await expect(page.locator("#guide")).toContainText("Tracking during heat-up");
  await page.clock.runFor(45000);
  await expect(page.locator("#pinStatus")).toContainText("Locked T3");
  await expect(page.locator("#profile")).toContainText("fit");
});
test("detects early immersion and locks the selected channel without a tap", async ({
  page,
}) => {
  await page.clock.install();
  await page.goto("/?mock=1&early=1");
  await expect(page.locator("#ns")).toHaveText("Online");
  await start(page);
  await page.click("#channel2");
  await page.clock.runFor(10000);
  await expect(page.locator("#phase")).toHaveText("Preheat");
  await page.clock.runFor(25000);
  await expect(page.locator("#pinStatus")).toContainText("Locked T3");
  await expect(page.locator("#phase")).toHaveText("Boost");
  await expect(page.locator("#guide")).toContainText("Tracking during heat-up");
});
