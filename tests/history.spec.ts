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
for (const target of [68, 70, 69])
  test(
    "reconnecting reconciles a 67°C dip against a goal of " + target + "°C",
    async ({ page }) => {
      await page.setViewportSize({ width: 375, height: 812 });
      await page.clock.install();
      await page.addInitScript((goal: number) => {
        const key = "sous-speed:v2:livelong";
        const now = Date.now();
        if (!localStorage.getItem(key))
          localStorage.setItem(
            key,
            JSON.stringify({
              target: goal,
              hours: 24,
              nano: "n",
              probe: "p",
              sensor: 1,
              started: now - 60000,
              verified: 12000,
              estimated: 16000,
              ...(goal === 69 ? { sleepAt: now - 22000, slow: true } : {}),
              bathReady: true,
              reached: false,
              completed: false,
              events: [],
              history: {
                session: 42,
                period: 5000,
                through: 10,
                observedAt: now - 20000,
                observedCore: 68,
                pending: [],
                missing: 0,
                samples: [],
                trace:
                  goal === 69
                    ? []
                    : [0, 1, 2, 3].map((i) => [
                        now - 18000 + i * 4000,
                        now - 14000 + i * 4000,
                        68,
                        68,
                        68,
                        68,
                        true,
                      ]),
              },
            }),
          );
        const value = new DataView(new ArrayBuffer(100));
        value.setUint32(4, 14, true);
        value.setUint32(8, 1760 << 13, true);
        value.setUint8(23, 2);
        value.setUint8(49, 1);
        value.setUint32(94, 42, true);
        value.setUint16(98, 5000, true);
        const status = Object.assign(new EventTarget(), {
          properties: { read: true },
          readValue: async () => value,
        });
        const tx = Object.assign(new EventTarget(), {
          startNotifications: async () => {},
          value: new DataView(new ArrayBuffer(93)),
        });
        const rx = {
          properties: { write: true },
          writeValueWithResponse: async (b: Uint8Array) => {
            if (b[4] !== 4 || b[6] !== 11 || b[10] !== 13)
              throw Error("Unexpected log request");
            [
              [7, 137],
              [81, 158],
              [13, 59],
            ].forEach(([lo, hi], i) => {
              const frame = new Uint8Array(tx.value.buffer, i * 31, 31);
              frame.set([202, 254, lo, hi, 4, 1, 24, 11 + i]);
              tx.value.setUint32(
                i * 31 + 11,
                (i === 1 ? 1740 : 1760) << 13,
                true,
              );
            });
            tx.dispatchEvent(new Event("characteristicvaluechanged"));
          },
        };
        const gatt = {
          connect: async () => gatt,
          getPrimaryService: async () => ({
            getCharacteristic: async (id: string) =>
              id.startsWith("6e400002")
                ? rx
                : id.startsWith("6e400003")
                  ? tx
                  : status,
          }),
          disconnect: () => {},
        };
        const device = Object.assign(new EventTarget(), { id: "p", gatt });
        Object.defineProperty(navigator, "bluetooth", {
          value: { requestDevice: async () => device },
        });
      }, target);
      await page.goto("/?long=1");
      await expect(page.locator("#heldTime")).toHaveText("00:00:28");
      if (target === 69) {
        await page.reload();
        await expect(page.locator("#holdSlow")).toBeChecked();
      }
      await page.click("#probe");
      await page.clock.runFor(1200);
      if (target === 69) {
        await expect(page.locator("#holdSplit")).toContainText(
          "probe only (bath unknown)",
        );
        await expect(page.locator("#holdPhase")).toHaveText("Paused");
        const saved = await page.evaluate(() =>
          JSON.parse(localStorage.getItem("sous-speed:v2:livelong")!),
        );
        expect(saved.probeOnly).toBeGreaterThan(18000);
        expect(saved.probeOnly).toBeLessThanOrEqual(20000);
        expect(saved.verified).toBe(12000);
        expect(saved.estimated).toBe(16000);
        await page.reload();
        await expect(page.locator("#holdSplit")).toContainText(
          "probe only (bath unknown)",
        );
        return;
      }
      const panel = page.locator("#holdComparison");
      await expect(panel).toContainText("0.60°F average absolute");
      await expect(panel).toContainText("1.80°F worst");
      await expect(panel).toContainText(
        target === 70 ? "−00:00:10 net" : "total unchanged",
      );
      await expect(page.locator("#holdPhase")).toHaveText("Paused");
      await expect(page.locator("#heldTime")).toHaveText(
        target === 70 ? "00:00:18" : "00:00:28",
      );
      await panel.locator("summary").click();
      await expect(panel.locator("canvas")).toBeVisible();
      await page.click("#c");
      await expect(panel).toContainText("0.33°C average absolute");
      page.once("dialog", (d) => d.accept());
      await page.click("#holdClear");
      await page.click("[data-page=logs]");
      await expect(page.locator("#pastComparison")).toContainText(
        "3 matched T2 readings",
      );
      expect(await page.evaluate(() => document.body.scrollWidth)).toBe(375);
    },
  );
