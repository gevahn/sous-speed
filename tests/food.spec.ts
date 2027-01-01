import { test, expect } from "@playwright/test";
test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/?mock=1");
  await page.click("[data-page=cook]");
});
test("cut and center doneness are independent of slider and display units", async ({
  page,
}) => {
  const target = page.locator("#target");
  await page.selectOption("#cut", "ribeye");
  await expect(target).toHaveValue("134.0");
  await page.selectOption("#doneness", "140");
  await expect(target).toHaveValue("140.0");
  await page.locator("#boost").press("Home");
  await expect(page.locator("#outerGoal")).toHaveText("140.0°F");
  await expect(page.locator("#bathCap")).toHaveText("140.0°F");
  await page.locator("#boost").press("ArrowRight");
  await expect(page.locator("#bathCap")).toHaveText("141.0°F");
  await page.locator("#boost").press("End");
  await expect(page.locator("#outerGoal")).toHaveText("146.0°F");
  await expect(target).toHaveValue("140.0");
  await page.click("#c");
  await expect(page.locator("#centerTarget")).toHaveText("60.0°C");
  await expect(page.locator("#doneness")).toHaveValue("140");
  await expect(page.locator("#state")).toHaveText("Idle");
  await page.selectOption("#doneness", "custom");
  await expect(target).toBeFocused();
  await target.fill("58");
  await expect(page.locator("#centerTarget")).toHaveText("58.0°C");
});
test("chicken profiles show safe targets, isolate logs and lock during a session", async ({
  page,
}) => {
  await page.selectOption("#protein", "Chicken");
  await expect(page.locator("#centerTarget")).toHaveText("165.0°F");
  await expect(page.locator("#foodSafety")).toContainText("165.0°F");
  await page.fill("#target", "130");
  await expect(page.locator("#begin")).toBeDisabled();
  await page.selectOption("#cut", "thigh");
  await expect(page.locator("#target")).toHaveValue("175.0");
  await expect(page.locator("#bathCap")).toHaveText("179.5°F");
  await page.locator("#cook").screenshot({ path: "test-results/chicken.png" });
  await page.click("#begin");
  for (const id of ["boost", "cut", "protein", "doneness"])
    await expect(page.locator("#" + id)).toBeDisabled();
  await expect(page.locator("#state")).toHaveText("Running");
  await page.click("#stop");
  await expect(page.locator("#state")).toHaveText("Idle");
  await page.click("[data-page=logs]");
  await expect(page.locator("#history")).toContainText("Chicken Thigh");
});
test("fan preset keeps its tuned limits when changing speed", async ({
  page,
}) => {
  await page.selectOption("#preset", "steak");
  await page.locator("#boost").press("Home");
  await expect(page.locator("#bathCap")).toHaveText("130.0°F");
  await page.locator("#boost").press("End");
  await expect(page.locator("#bathCap")).toHaveText("138.5°F");
  await expect(page.locator("#centerTarget")).toHaveText("130.0°F");
  await page.selectOption("#protein", "Chicken");
  await expect(page.locator("#preset")).toHaveValue("standard");
  await expect(page.locator("#target")).toHaveValue("165.0");
  for (const width of [320, 375, 430, 1024]) {
    await page.setViewportSize({ width, height: 812 });
    expect(await page.evaluate(() => document.body.scrollWidth)).toBe(width);
  }
});

test("interrupted chicken session restores its selection without restarting", async ({
  page,
}) => {
  await page.selectOption("#protein", "Chicken");
  await page.click("#begin");
  await expect(page.locator("#state")).toHaveText("Running");
  await page.reload();
  await expect(page.locator("#protein")).toHaveValue("Chicken");
  await expect(page.locator("#cut")).toHaveValue("breast");
  await expect(page.locator("#target")).toHaveValue("165.0");
  await expect(page.locator("#centerTarget")).toHaveText("165.0°F");
  await expect(page.locator("#state")).toHaveText("Idle");
});

test("slider predicts simulated fan benefit, depth peaks and exact arrival without starting", async ({
  page,
}) => {
  await page.selectOption("#preset", "steak");
  await expect(page.locator("#exactTimes")).toContainText("63.9 min", {
    timeout: 15000,
  });
  await expect(page.locator("#exactTimes")).toContainText("57.6 min");
  await expect(page.locator("#sectionView")).toContainText("131.2°F");
  await expect(page.locator("#assumptions")).toContainText("Hypothetical");
  await expect(page.locator("#modelWarning")).toContainText("fallback");
  await page.locator("#boost").press("Home");
  await expect(page.locator("#comparisonTimes")).toContainText(
    "Similar timing",
    { timeout: 15000 },
  );
  await expect(page.locator("#exactTimes")).toContainText("Not reached in 4 h");
  await page.click("#c");
  await expect(page.locator("#sectionView")).toContainText("°C");
  await expect(page.locator("#state")).toHaveText("Idle");
  await page.selectOption("#preset", "standard");
  await page.fill("#thickness", "0");
  await expect(page.locator("#cookPreview")).toBeHidden();
});

test("compares matching pot calibrations instead of estimating extra cooling", async ({
  page,
}) => {
  await page.evaluate(() => {
    const prefix = "sous-speed:v2:demo";
    const base = {
      container: "Tub",
      litres: 10,
      rate: 0.56,
      gradient: 0.02,
      lid: false,
      sleeve: false,
      fan: false,
    };
    localStorage.setItem(
      prefix + "baths2",
      JSON.stringify({
        off: base,
        wrong: { ...base, fan: true, lid: true, rate: 0.65 },
        on: { ...base, fan: true, rate: 0.91 },
      }),
    );
    localStorage.setItem(prefix + "selected2", JSON.stringify("off"));
  });
  await page.reload();
  await page.click("[data-page=cook]");
  await expect(page.locator("#assumptions")).toContainText(
    "Matching calibration (0.93°F/min)",
    { timeout: 15000 },
  );
  await page.selectOption("#pot", "on");
  await expect(page.locator("#comparisonTimes")).toContainText("Fan off", {
    timeout: 15000,
  });
  await expect(page.locator("#assumptions")).toContainText(
    "Matching calibration (0.58°F/min)",
  );
  await expect(page.locator("#state")).toHaveText("Idle");
});
