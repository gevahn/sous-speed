import { test, expect } from "@playwright/test";
test("measured fan bath comparison replays the model without hardware", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/?mock=1&fan=1");
  await expect(page.locator("#arrival")).toHaveText("58.3 min");
  await expect(page.locator("#peak")).toHaveText("130.37°F");
  await page
    .locator("#comparison")
    .screenshot({ path: "test-results/comparison.png" });
  await page.selectOption("#lossScale", ".5");
  await expect(page.locator("#fallback")).toContainText("lagging");
  await expect(page.locator("#peak")).toHaveText("131.59°F");
  await page.selectOption("#lossScale", "1");
  await page.selectOption("#strategy", "current");
  await expect(page.locator("#arrival")).toHaveText("63.9 min");
  await page.click("#c");
  await expect(page.locator("#peak")).toContainText("°C");
  await page.selectOption("#strategy", "constant");
  await expect(page.locator("#timeline")).toContainText("not reached");
  await expect(page.locator("#state")).toHaveText("Idle");
});
