import { test, expect } from "@playwright/test";
test("a paused long cook retains its verified clock and exports recovered readings after archive", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/?long=1");
  await page.evaluate(() => {
    const now = Date.now();
    localStorage.setItem(
      "sous-speed:v2:livelong",
      JSON.stringify({
        target: 68,
        hours: 24,
        nano: "n",
        probe: "p",
        sensor: 1,
        started: now - 60000,
        verified: 12000,
        bathReady: true,
        reached: true,
        completed: false,
        events: [],
        history: {
          session: 42,
          period: 5000,
          through: 13,
          pending: [],
          missing: 0,
          samples: [11, 12].map((seq) => ({
            seq,
            t: Array(8).fill(68),
            at: now - (13 - seq) * 5000,
          })),
        },
      }),
    );
  });
  await page.reload();
  await expect(page.locator("#holdRecovered")).toContainText(
    "2 recovered readings · T2",
  );
  await expect(page.locator("#heldTime")).toHaveText("00:00:12");
  await expect(page.locator("#holdExport")).toBeVisible();
  page.once("dialog", (d) => d.accept());
  await page.click("#holdClear");
  await page.reload();
  await page.click("[data-page=logs]");
  const download = page.waitForEvent("download");
  await page.click("#pastRecovery", { timeout: 5000 });
  expect((await download).suggestedFilename()).toMatch(/^probe-history-.*csv$/);
  expect(
    await page.evaluate(() => document.body.scrollWidth),
  ).toBeLessThanOrEqual(375);
});
