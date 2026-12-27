import { test, expect } from "@playwright/test";
for (const mode of ["both", "stall", "unsupported"]) {
  test(
    "diagnostic picker and live reads · " + mode,
    async ({ page, context }) => {
      await page.clock.install();
      await context.grantPermissions(["clipboard-read", "clipboard-write"]);
      await page.addInitScript((mode) => {
        const data = new DataView(new ArrayBuffer(23));
        data.setUint8(0, 1);
        data.setUint32(1, 987654321, true);
        const view = new DataView(new ArrayBuffer(30));
        view.setUint8(23, 2);
        let seq = 0;
        const ch = Object.assign(new EventTarget(), {
          properties: { read: true, notify: true },
          readValue: async () => {
            if (mode === "stall") return new Promise(() => {});
            view.setUint32(4, ++seq, true);
            return view;
          },
          startNotifications: () => new Promise(() => {}),
        });
        const device = Object.assign(new EventTarget(), {
          id: "PRIVATE-SERIAL",
          gatt: {
            connect: async () => ({
              getPrimaryService: async () => ({
                getCharacteristic: async () => ch,
              }),
            }),
            disconnect: () => {},
          },
          watchAdvertisements:
            mode === "unsupported"
              ? undefined
              : async ({ signal }: { signal: AbortSignal }) => {
                  sessionStorage.scans = (sessionStorage.scans || "") + "1";
                  const timer = setInterval(
                    () =>
                      device.dispatchEvent(
                        Object.assign(new Event("advertisementreceived"), {
                          device,
                          rssi: Number(sessionStorage.dbm || -56),
                          manufacturerData: new Map([[0x09c7, data]]),
                        }),
                      ),
                    250,
                  );
                  signal.addEventListener("abort", () => {
                    clearInterval(timer);
                    sessionStorage.scan = "stopped";
                  });
                },
        });
        Object.defineProperty(navigator, "bluetooth", {
          value: {
            requestDevice: async (opts: RequestDeviceOptions) => {
              if (!opts.optionalManufacturerData?.includes(0x09c7))
                throw Error("Missing permission");
              return device;
            },
          },
        });
        Object.defineProperty(navigator, "canShare", { value: () => true });
        Object.defineProperty(navigator, "share", {
          value: async ({ files }: { files: File[] }) => {
            sessionStorage.report = await files[0].text();
          },
        });
      }, mode);
      await page.setViewportSize({ width: 320, height: 740 });
      await page.goto("/?diagnostics=1");
      await page.click("#btStart");
      await expect(page.locator("#btPhase")).toHaveText("Comparing");
      await page.clock.runFor(12500);
      if (mode === "unsupported")
        await expect(page.locator("#btHint")).toContainText("Scan unavailable");
      else await expect(page.locator("#advStats")).toContainText("-56 dBm");
      if (mode === "stall") {
        await expect(page.locator("#btHint")).toContainText("timeout");
        await expect(page.locator("#core")).toContainText("—");
      } else await expect(page.locator("#readStats")).toContainText("advances");
      await page.click("#btEnd");
      await expect(page.locator("#btPhase")).toHaveText("Stopped");
      if (mode === "stall")
        expect(await page.evaluate(() => sessionStorage.scan)).toBe("stopped");
      if (mode === "both") {
        // Finish the comparison while the live alert keeps using the same scan.
        expect(await page.evaluate(() => sessionStorage.scans)).toBe("1");
        await page.evaluate(() => (sessionStorage.dbm = "-86"));
        await page.clock.runFor(4000);
        await expect(page.locator("#probeSignal")).toBeVisible();
        await expect(page.locator("#ps")).toHaveText("Online");
        await page.evaluate(() => (sessionStorage.dbm = "-65"));
        await page.clock.runFor(4000);
        await expect(page.locator("#probeSignal")).toBeHidden();
        await page.click("#probe");
        expect(await page.evaluate(() => sessionStorage.scan)).toBe("stopped");
      }
      expect(await page.evaluate(() => document.body.scrollWidth)).toBe(320);
      await page.click("#btCopy");
      const summary = await page.evaluate(() => navigator.clipboard.readText());
      expect(summary).toContain("GATT");
      expect(summary).not.toContain("PRIVATE-SERIAL");
      await page.click("#btShare");
      await expect(page.locator("#btMessage")).toHaveText("Shared");
      const report = await page.evaluate(() => sessionStorage.report);
      expect(report).toContain("READ");
      expect(report).not.toMatch(/987654321|PRIVATE-SERIAL/);
      await page.reload();
      await expect(page.locator("#btMessage")).toHaveText(summary);
    },
  );
}
test("auto-finish a simulation and download the report", async ({ page }) => {
  await page.clock.install();
  await page.goto("/?mock=1&diagnostics=1");
  await page.click("#btStart");
  await page.clock.runFor(61000);
  await expect(page.locator("#btPhase")).toHaveText("Complete");
  await expect(page.locator("#btText")).toContainText("SIMULATION");
  const download = page.waitForEvent("download");
  await page.click("#btSave");
  expect((await download).suggestedFilename()).toBe("sous-speed-bt.txt");
});
