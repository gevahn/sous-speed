import { test, expect } from "@playwright/test";
test.beforeEach(async ({ page }) => {
  await page.clock.install();
  await page.setViewportSize({ width: 375, height: 812 });
  await page.addInitScript(() => {
    let calls = 0,
      seq = 0,
      raw = 0;
    const data = Object.assign(new EventTarget(), {
      properties: { read: true, notify: true },
      value: new DataView(new ArrayBuffer(30)),
      startNotifications: async () => {
        sessionStorage.subs = (sessionStorage.subs || "") + "1";
        if (sessionStorage.bag) return new Promise<void>(() => {});
        if (sessionStorage.rejectNotify)
          throw new DOMException("Subscription failed", "NetworkError");
        sessionStorage.stuck = "";
        data.value = await data.readValue();
        setTimeout(
          () => data.dispatchEvent(new Event("characteristicvaluechanged")),
          10,
        );
      },
      readValue: async () => {
        if (sessionStorage.bag) {
          const link = sessionStorage.opens.length;
          if (link === 1 || (link === 2 && sessionStorage.firstReturned))
            throw new DOMException("GATT Error Unknown.", "NotSupportedError");
          if (link === 2) sessionStorage.firstReturned = "1";
        }
        if (sessionStorage.stuck && sessionStorage.opens.length === 2)
          return new Promise<DataView>(() => {});
        if (sessionStorage.cached && sessionStorage.opens.length === 2)
          return data.value;
        if (!calls++)
          throw new DOMException("Transient failure", "NetworkError");
        const v = new DataView(new ArrayBuffer(30));
        v.setUint32(4, ++seq, true);
        v.setUint8(21, raw && !sessionStorage.tip ? 0 : 1);
        v.setUint8(23, raw ? 17 : 1);
        v.setUint16(24, raw, true);
        let bits = 0n;
        for (let i = 0; i < 8; i++) bits |= 800n << BigInt(i * 13);
        for (let i = 8; i <= 20; i++) {
          v.setUint8(i, Number(bits & 255n));
          bits >>= 8n;
        }
        data.value = v;
        return v;
      },
    });
    const tx = Object.assign(new EventTarget(), {
      value: new DataView(Uint8Array.of(202, 254, 93, 20, 5, 1, 0).buffer),
      startNotifications: async () => {},
    });
    const rx = {
      properties: { write: true },
      writeValueWithResponse: async (b: Uint8Array) => {
        raw = (b[6] | (b[7] << 8)) & 1023;
        sessionStorage.writes = (sessionStorage.writes || "") + raw + ",";
        tx.dispatchEvent(new Event("characteristicvaluechanged"));
      },
    };
    const gatt = {
      connected: false,
      async connect() {
        sessionStorage.opens = (sessionStorage.opens || "") + "1";
        this.connected = true;
        return this;
      },
      getPrimaryService: async (id: string) => {
        if (sessionStorage.stall && sessionStorage.opens.length === 2)
          return new Promise(() => {});
        if (sessionStorage.failDiscovery && sessionStorage.opens.length <= 3)
          throw new DOMException("Discovery failed", "NetworkError");
        return {
          getCharacteristic: async (c: string) =>
            id.startsWith("6e40") ? (c.startsWith("6e400002") ? rx : tx) : data,
        };
      },
      disconnect() {
        this.connected = false;
        device.dispatchEvent(new Event("gattserverdisconnected"));
      },
    };
    const device = Object.assign(new EventTarget(), { id: "cpt", gatt });
    window.addEventListener("test-drop", () => gatt.disconnect());
    Object.defineProperty(navigator, "bluetooth", {
      value: {
        requestDevice: async (opts: any) => {
          if (
            sessionStorage.picked ||
            !opts.optionalServices.some((s: string) => s.startsWith("6e400001"))
          )
            throw Error("permission or picker");
          sessionStorage.picked = "1";
          return device;
        },
      },
    });
  });
  await page.goto("/");
  await page.click("#probe");
  await expect(page.locator("#prepProbe")).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.writes)).toBeUndefined();
  await page.click("#prepProbe");
  await page.clock.runFor(4500);
  await expect(page.locator("#predictionNote")).toContainText("verified");
  await expect(page.locator("#core")).toContainText("68.0");
});
test("preparation survives link loss, retries without the picker and restores once", async ({
  page,
}) => {
  await page.evaluate(() => window.dispatchEvent(new Event("test-drop")));
  await page.clock.runFor(4000);
  await expect(page.locator("#ps")).toHaveText("Retrying");
  expect(await page.evaluate(() => sessionStorage.opens)).toBe("1");
  await page.clock.runFor(2500);
  await expect(page.locator("#ps")).toHaveText("Online");
  expect(await page.evaluate(() => sessionStorage.opens)).toBe("11");
  await page.click("#clearProbe");
  await page.clock.runFor(4500);
  expect(await page.evaluate(() => sessionStorage.writes)).toMatch(/^\d+,0,$/);
  await expect(page.locator("#clearProbe")).toBeHidden();
});
test("repeated discovery failures each get a fixed six-second cooldown", async ({
  page,
}) => {
  // Freeze real time before measuring the six-second boundaries under load.
  await page.clock.pauseAt(
    new Date(await page.evaluate(() => Date.now() + 1500)),
  );
  await page.evaluate(() => {
    sessionStorage.failDiscovery = "1";
    window.dispatchEvent(new Event("test-drop"));
  });
  for (let n = 1; n <= 3; n++) {
    await page.clock.runFor(5500);
    expect(await page.evaluate(() => sessionStorage.opens.length)).toBe(n);
    await page.clock.runFor(550);
    expect(await page.evaluate(() => sessionStorage.opens.length)).toBe(n + 1);
  }
  await expect(page.locator("#ps")).toHaveText("Online");
});
test("stalled probe service discovery expires after five seconds before a six-second retry", async ({
  page,
}) => {
  await page.evaluate(() => {
    sessionStorage.stall = "1";
    window.dispatchEvent(new Event("test-drop"));
  });
  await page.clock.runFor(10600);
  await expect(page.locator("#pProgress")).toContainText("Finding service");
  await page.clock.runFor(800);
  await expect(page.locator("#ps")).toHaveText("Retrying");
  await page.clock.runFor(5100);
  expect(await page.evaluate(() => sessionStorage.opens.length)).toBe(2);
  await page.clock.runFor(1000);
  await expect(page.locator("#ps")).toHaveText("Online");
  expect(await page.evaluate(() => sessionStorage.opens.length)).toBe(3);
});
for (const issue of ["stuck", "cached", "rejectNotify"]) {
  test(
    "automatic recovery rotates transports after " + issue,
    async ({ page }) => {
      await page.evaluate((mode) => {
        sessionStorage[mode] = "1";
        if (mode === "rejectNotify") sessionStorage.stuck = "1";
        window.dispatchEvent(new Event("test-drop"));
      }, issue);
      await page.clock.runFor(15500);
      await expect(page.locator("#ps")).toHaveText(
        issue === "cached" ? "Stale" : "Retrying",
      );
      await page.clock.runFor(13000);
      await expect(page.locator("#ps")).toHaveText("Online");
      await expect(page.locator("#core")).toHaveText("68.0°F");
      expect(await page.evaluate(() => sessionStorage.subs)).toBe("1");
      expect(await page.evaluate(() => sessionStorage.opens.length)).toBe(
        issue === "rejectNotify" ? 4 : 3,
      );
    },
  );
}
test("one sample, repeated Android GATT failure and notification timeout still recover without a picker", async ({
  page,
}) => {
  await page.evaluate(() => (sessionStorage.bag = "1"));
  await page.clock.runFor(11000);
  expect(await page.evaluate(() => sessionStorage.opens.length)).toBe(2);
  await expect(page.locator("#pProgress")).toContainText("next notifications");
  await page.clock.runFor(18000);
  expect(await page.evaluate(() => sessionStorage.subs)).toBe("1");
  await expect(page.locator("#pProgress")).toContainText("next direct read");
  await page.clock.runFor(8000);
  await expect(page.locator("#ps")).toHaveText("Online");
  expect(await page.evaluate(() => sessionStorage.opens.length)).toBe(4);
});
test("cancelling the cooldown leaves no reconnect timer", async ({ page }) => {
  await page.evaluate(() => window.dispatchEvent(new Event("test-drop")));
  await page.click("#cancelProbeRetry");
  await page.clock.runFor(9000);
  await expect(page.locator("#ps")).toHaveText("Offline");
  expect(await page.evaluate(() => sessionStorage.opens)).toBe("1");
});
test("instant packets do not replace or refresh the last full reading", async ({
  page,
}) => {
  await page.evaluate(() => (sessionStorage.tip = "1"));
  await page.clock.runFor(3500);
  await expect(page.locator("#core")).toContainText("68.0");
  await page.clock.runFor(8000);
  await expect(page.locator("#core")).not.toContainText("68.0");
  await expect(page.locator("#ps")).toHaveText("Tip only");
  expect(await page.evaluate(() => sessionStorage.opens)).toBe("1");
});
